import {
  listIssueComments,
  listIssues,
  listPullRequestReviews,
  listReviewComments,
  type ListedComment,
  type RepositoryRef
} from "@pacer/shared";
import type { Pool } from "pg";
import { EmbeddingPipeline, computeEntityEmbeddingId, discussionEmbeddingsConfigured, type EmbeddingInput } from "../pipeline/embeddings.js";
import { GraphStore } from "../pipeline/graph-store.js";
import { HISTORY_WINDOW_DAYS } from "./repository-sync.js";

const MAX_ITEMS_PER_RUN = 5000;
const EMBEDDING_BATCH_SIZE = 128;
const MAX_RECONCILE_ITEMS = 50_000;
const RECONCILE_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
// Items updated while a run is listing can sort before its start time.
const CURSOR_OVERLAP_MS = 60_000;

const EPOCH = "1970-01-01T00:00:00Z";

export const discussionApi = { listIssues, listIssueComments, listReviewComments, listPullRequestReviews };
export type DiscussionApi = typeof discussionApi;

export type DiscussionOutcome = "synced" | "deferred" | "disabled";

interface RepositoryRow {
  full_name: string;
  installation_id: string;
  state: string;
  discussions_synced_at: Date | null;
  discussions_reconciled_at: Date | null;
}

/**
 * Catches issues, PRs, comments and reviews up from a time cursor. The same
 * run is the first backfill (cursor unset, so one history window) and the
 * repair for missed webhooks. Ids are entity-based, so an item seen by both a
 * webhook and this sync is one row.
 *
 * GitHub offers no listing of deletions, so a weekly `reconcileDeletions`
 * covers deletions whose webhook was lost.
 */
export class DiscussionSyncer {
  private readonly store: GraphStore;

  constructor(
    private readonly pool: Pool,
    private readonly embeddings: Pick<EmbeddingPipeline, "upsert"> = new EmbeddingPipeline(),
    private readonly github: DiscussionApi = discussionApi
  ) {
    this.store = new GraphStore(pool);
  }

  async sync(repositoryId: string, now: Date = new Date()): Promise<DiscussionOutcome> {
    const result = await this.pool.query<RepositoryRow>(
      `SELECT full_name, installation_id, state, discussions_synced_at, discussions_reconciled_at FROM repositories WHERE id = $1`,
      [repositoryId]
    );
    const repository = result.rows[0];
    if (!repository || repository.state === "disabled") return "disabled";
    // The cursor stays put, so these items are picked up once a key exists,
    // rather than being marked seen without ever being embedded.
    if (!discussionEmbeddingsConfigured()) return "deferred";

    const [owner, repo] = repository.full_name.split("/");
    const ref: RepositoryRef = { installationId: Number(repository.installation_id), owner, repo };
    const windowStart = new Date(now.getTime() - HISTORY_WINDOW_DAYS * 24 * 60 * 60 * 1000);
    const since = (repository.discussions_synced_at ?? windowStart).toISOString();

    const issues = await this.github.listIssues(ref, since, MAX_ITEMS_PER_RUN);
    const comments = await this.github.listIssueComments(ref, since, MAX_ITEMS_PER_RUN);
    const reviewComments = await this.github.listReviewComments(ref, since, MAX_ITEMS_PER_RUN);

    const metadata = { repo: repository.full_name, backfilled: true };
    const inputs: EmbeddingInput[] = [];
    const add = (sourceType: EmbeddingInput["sourceType"], entityKey: string, text: string | null, extra: Record<string, unknown>) => {
      if (!text?.trim()) return;
      inputs.push({
        embeddingId: computeEntityEmbeddingId(repositoryId, sourceType, entityKey),
        repoId: repositoryId,
        sourceType,
        metadata: { ...metadata, ...extra, entityKey },
        text
      });
    };

    for (const issue of issues) {
      const kind = issue.isPullRequest ? "pr" : "issue";
      add(kind, `${kind}/${issue.number}`, `${issue.title}\n\n${issue.body ?? ""}`.trim(), { [kind]: String(issue.number) });
      if (!issue.isPullRequest) continue;
      for (const review of await this.github.listPullRequestReviews(ref, issue.number)) {
        add("review", `review/${review.id}`, review.body, { pr: String(issue.number) });
      }
    }
    for (const comment of comments) add("comment", `comment/${comment.id}`, comment.body, { entityId: String(comment.id) });
    for (const comment of reviewComments) add("review", `review-comment/${comment.id}`, comment.body, { entityId: String(comment.id) });

    for (let i = 0; i < inputs.length; i += EMBEDDING_BATCH_SIZE) {
      await this.embeddings.upsert(inputs.slice(i, i + EMBEDDING_BATCH_SIZE));
    }
    for (const comment of reviewComments) await this.anchorReviewComment(repositoryId, comment);

    await this.pool.query(`UPDATE repositories SET discussions_synced_at = $2, updated_at = now() WHERE id = $1`, [
      repositoryId,
      nextCursor(now, [issues, comments, reviewComments])
    ]);

    const lastReconciled = repository.discussions_reconciled_at?.getTime() ?? 0;
    if (now.getTime() - lastReconciled >= RECONCILE_INTERVAL_MS) {
      await this.reconcileDeletions(repositoryId, ref, now);
    }
    return "synced";
  }

  /**
   * Removes stored items GitHub no longer has. The stored keys are read before
   * listing, so an item created during the listing can't be mistaken for
   * deleted. A listing that hit its cap is skipped whole, because an absent
   * item there proves nothing. Reviews are excluded: they can't be listed
   * repo-wide, and GitHub doesn't allow deleting a submitted one.
   */
  async reconcileDeletions(repositoryId: string, ref: RepositoryRef, now: Date = new Date()): Promise<number> {
    const stored = await this.pool.query<{ embedding_id: string; entity_key: string }>(
      `SELECT embedding_id, metadata->>'entityKey' AS entity_key
         FROM embeddings
        WHERE repo_id = $1 AND metadata ? 'entityKey'`,
      [repositoryId]
    );

    const issues = await this.github.listIssues(ref, EPOCH, MAX_RECONCILE_ITEMS);
    const comments = await this.github.listIssueComments(ref, EPOCH, MAX_RECONCILE_ITEMS);
    const reviewComments = await this.github.listReviewComments(ref, EPOCH, MAX_RECONCILE_ITEMS);

    const live = new Map<string, Set<string> | null>();
    const complete = (listing: unknown[], keys: string[]) => (listing.length < MAX_RECONCILE_ITEMS ? new Set(keys) : null);
    const issueKeys = complete(issues, issues.map((issue) => `${issue.isPullRequest ? "pr" : "issue"}/${issue.number}`));
    live.set("issue", issueKeys);
    live.set("pr", issueKeys);
    live.set("comment", complete(comments, comments.map((comment) => `comment/${comment.id}`)));
    live.set("review-comment", complete(reviewComments, reviewComments.map((comment) => `review-comment/${comment.id}`)));

    const missing = stored.rows.filter((row) => {
      const keys = live.get(row.entity_key.slice(0, row.entity_key.indexOf("/")));
      return keys != null && !keys.has(row.entity_key);
    });

    if (missing.length > 0) {
      await this.pool.query(`DELETE FROM embeddings WHERE embedding_id = ANY($1::text[])`, [missing.map((row) => row.embedding_id)]);
      for (const row of missing) {
        if (row.entity_key.startsWith("review-comment/")) {
          await this.store.deleteDiscussion("review_comment", row.entity_key.slice("review-comment/".length));
        }
      }
    }
    await this.pool.query(`UPDATE repositories SET discussions_reconciled_at = $2 WHERE id = $1`, [repositoryId, now]);
    return missing.length;
  }

  private async anchorReviewComment(repositoryId: string, comment: ListedComment): Promise<void> {
    if (!comment.path) return;
    const treeNodeId = await this.store.findCurrentFileNodeId(repositoryId, comment.path);
    if (!treeNodeId) return;
    await this.store.insertDiscussion({
      treeNodeId,
      source: "review_comment",
      externalId: String(comment.id),
      hunkStartLine: comment.startLine ?? comment.line ?? null,
      hunkEndLine: comment.line ?? null,
      authorName: comment.authorLogin ?? null,
      authorEmail: null,
      embeddingId: computeEntityEmbeddingId(repositoryId, "review", `review-comment/${comment.id}`)
    });
  }
}

/**
 * The start of this run, unless a listing hit the cap: then only up to the
 * earliest place any capped listing stopped (they sort oldest-update first),
 * so the next run continues rather than skipping the remainder.
 */
function nextCursor(now: Date, listings: { updatedAt: string }[][]): Date {
  let cursor = new Date(now.getTime() - CURSOR_OVERLAP_MS);
  for (const listing of listings) {
    if (listing.length < MAX_ITEMS_PER_RUN) continue;
    const stoppedAt = new Date(listing[listing.length - 1].updatedAt);
    if (stoppedAt < cursor) cursor = stoppedAt;
  }
  return cursor;
}
