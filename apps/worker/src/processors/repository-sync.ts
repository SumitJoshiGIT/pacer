import {
  getArchiveFiles,
  getBranchHead,
  getCommit,
  getDefaultBranch,
  getFileContent,
  getRepositoryTree,
  compareCommits,
  listCommits,
  type ChangedFile,
  type CommitSummary,
  type RepositoryRef,
  type TreeBlob
} from "@pacer/shared";
import type { Pool } from "pg";
import { extractSymbolsByPath, resolveEdges, toFileNode, toSymbolNode } from "../pipeline/graph-nodes.js";
import { GraphStore } from "../pipeline/graph-store.js";
import { importCandidatesOf, isParseableSourceFile } from "../pipeline/import-extractor.js";
import { diffTree } from "../pipeline/tree-diff.js";

// Above this many files the tarball wins: one request against one per file.
const ARCHIVE_THRESHOLD_FILES = 30;
// Matches the Blobs API's useful range; anything larger isn't hand-written source.
const MAX_PARSED_FILE_BYTES = 1024 * 1024;
// A head that keeps moving during a sync is picked up by the next run anyway.
const MAX_CATCH_UP_ROUNDS = 5;
// Ownership history depth: one API request per commit, so this is the budget
// a new repo spends, at low priority, after its tree is already usable.
export const HISTORY_WINDOW_DAYS = 365;
export const MAX_HISTORY_COMMITS = 2000;
const MAX_GAP_COMMITS = 500;

export const githubApi = {
  getDefaultBranch,
  getBranchHead,
  getRepositoryTree,
  getFileContent: (ref: RepositoryRef, blobSha: string) => getFileContent(ref.installationId, ref.owner, ref.repo, blobSha),
  getArchiveFiles,
  compareCommits,
  listCommits,
  getCommit
};

export type GithubApi = typeof githubApi;

export type SyncOutcome = "disabled" | "empty" | "current" | "synced" | "superseded";
export type HistoryOutcome = "complete" | "not-ready" | "already-complete";

interface RepositoryRow {
  id: string;
  full_name: string;
  installation_id: string;
  state: string;
  head_sha: string | null;
  default_branch: string | null;
  history_completed_at: Date | null;
}

export class RepositorySyncer {
  private readonly store: GraphStore;

  constructor(
    private readonly pool: Pool,
    private readonly github: GithubApi = githubApi
  ) {
    this.store = new GraphStore(pool);
  }

  /**
   * Makes the stored graph equal the default branch's head, however it got out
   * of step: a first run, missed webhooks, a force-push and a crashed run all
   * reduce to the same comparison of stored tree against real tree, so there's
   * no replay and nothing to get out of order. Idempotent; the cursor moves
   * only in the transaction that writes the delta. Repeats until the head holds
   * still, because a push during a run collapses into the run already queued.
   */
  async sync(repositoryId: string): Promise<SyncOutcome> {
    let outcome: SyncOutcome = "current";
    for (let round = 0; round < MAX_CATCH_UP_ROUNDS; round++) {
      const result = await this.syncOnce(repositoryId);
      if (result !== "synced") return round === 0 ? result : outcome;
      outcome = result;
    }
    return outcome;
  }

  private async syncOnce(repositoryId: string): Promise<SyncOutcome> {
    const repository = await this.loadRepository(repositoryId);
    if (!repository || repository.state === "disabled") return "disabled";

    const ref = toRepositoryRef(repository);
    const defaultBranch = await this.github.getDefaultBranch(ref);
    const head = await this.github.getBranchHead(ref, defaultBranch);
    if (head === null) {
      // Nothing to index yet. Settled rather than left 'connected', which the
      // UI treats as in progress; the first push enqueues a sync as usual.
      await this.setState(repositoryId, "indexed");
      return "empty";
    }
    if (head === repository.head_sha && defaultBranch === repository.default_branch) {
      // Already in step, which is also how a repo leaves 'error': a failed
      // job's cause has passed and there's nothing left to redo.
      if (repository.state === "error") await this.clearError(repositoryId, repository);
      return "current";
    }

    if (repository.head_sha === null) await this.setState(repositoryId, "indexing");

    // Attribution for the commits this sync is about to cover. Written before
    // the delta and independently of it: on a retry, recorded commits are
    // skipped. A non-linear gap (force-push) has no commit list to walk, so the
    // write below reopens the history walk, which re-derives attribution.
    let historyRewritten = false;
    if (repository.head_sha !== null) {
      const gap = await this.github.compareCommits(ref, repository.head_sha, head, MAX_GAP_COMMITS);
      if (gap.linear) await this.recordCommits(repositoryId, ref, gap.commits);
      historyRewritten = !gap.linear && repository.history_completed_at !== null;
    }

    const tree = await this.github.getRepositoryTree(ref, head);
    const delta = diffTree(await this.store.loadCurrentTree(repositoryId), tree);
    // A new file can complete an import that was dangling, in a file this delta
    // doesn't otherwise touch. Those files are parsed for edges only: they stay
    // out of the delta, so their existing nodes remain current.
    const arrivals = delta.filter((file) => file.status === "added" || file.status === "renamed").map((file) => file.path);
    const deltaPaths = new Set(delta.map((file) => file.path));
    const importers = (await this.store.findImportersOf(repositoryId, arrivals)).filter((path) => !deltaPaths.has(path));
    const contentByPath = await this.fetchParseableContents(ref, head, [...delta, ...importerFiles(importers, tree)], tree);
    const symbolsByPath = extractSymbolsByPath(contentByPath);

    const applied = await this.store.applySyncDelta({
      repositoryId,
      expectedHeadSha: repository.head_sha,
      headSha: head,
      defaultBranch,
      resetHistory: historyRewritten,
      buildNodes: (commitTreeId) =>
        delta.flatMap((file) => [
          toFileNode(commitTreeId, repositoryId, head, file, candidatesFor(file.path, contentByPath)),
          ...(symbolsByPath.get(file.path) ?? []).map((symbol) => toSymbolNode(commitTreeId, repositoryId, head, file, symbol))
        ]),
      buildEdges: (currentNodes) => resolveEdges(contentByPath, symbolsByPath, currentNodes)
    });
    if (!applied) return "superseded";

    await this.setState(repositoryId, repository.history_completed_at && !historyRewritten ? "live_webhook" : "indexed");
    return "synced";
  }

  /**
   * Backfills attribution for the default branch: per-commit diffs, within the
   * window and cap, into the 'commit' stream. Resumable, since recorded commits
   * are skipped and each commit is written in its own transaction, so a rate
   * limit mid-walk loses nothing. The current tree never depends on this.
   *
   * Pruning runs only on an uncapped listing: past the cap, an unlisted commit
   * may simply not have been reached.
   */
  async walkHistory(repositoryId: string, now: Date = new Date()): Promise<HistoryOutcome> {
    const repository = await this.loadRepository(repositoryId);
    if (!repository?.head_sha || repository.state === "disabled") return "not-ready";
    if (repository.history_completed_at) return "already-complete";

    const ref = toRepositoryRef(repository);
    const since = new Date(now.getTime() - HISTORY_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString();
    const commits = await this.github.listCommits(ref, repository.head_sha, { since, max: MAX_HISTORY_COMMITS });
    await this.recordCommits(repositoryId, ref, commits);
    if (commits.length < MAX_HISTORY_COMMITS) {
      await this.store.pruneUnreachableCommits(repositoryId, since, commits.map((commit) => commit.sha));
    }

    await this.pool.query(
      `UPDATE repositories
          SET history_completed_at = now(), updated_at = now(),
              state = CASE WHEN state = 'indexed' THEN 'live_webhook' ELSE state END
        WHERE id = $1`,
      [repositoryId]
    );
    return "complete";
  }

  /** The job gave up. Kept until a later run succeeds; see `sync`. */
  async recordFailure(repositoryId: string, message: string): Promise<void> {
    await this.pool.query(`UPDATE repositories SET state = 'error', sync_error = $2, updated_at = now() WHERE id = $1 AND state <> 'disabled'`, [
      repositoryId,
      message.slice(0, 1000)
    ]);
  }

  async needsHistory(repositoryId: string): Promise<boolean> {
    const repository = await this.loadRepository(repositoryId);
    return repository !== null && repository.head_sha !== null && repository.history_completed_at === null;
  }

  // Merge commits are skipped: their diff against the first parent restates
  // the branch's commits, which would credit the merger for that work.
  private async recordCommits(repositoryId: string, ref: RepositoryRef, commits: CommitSummary[]): Promise<void> {
    const candidates = commits.filter((commit) => !commit.isMerge);
    if (candidates.length === 0) return;
    const recorded = await this.store.findRecordedCommits(repositoryId, candidates.map((commit) => commit.sha));

    for (const candidate of candidates) {
      if (recorded.has(candidate.sha)) continue;
      const commit = await this.github.getCommit(ref, candidate.sha);
      await this.store.insertCommitDiff({
        repositoryId,
        commitSha: commit.sha,
        authoredAt: commit.authoredAt,
        authorName: commit.authorName,
        authorEmail: commit.authorEmail,
        buildNodes: (commitTreeId) => commit.files.map((file) => toFileNode(commitTreeId, repositoryId, commit.sha, file))
      });
    }
  }

  /**
   * Source text for the delta's parseable files. Unlike the old push path, a
   * failed fetch fails the sync: skipping would advance the cursor past a file
   * that then never gets parsed. Only "GitHub has no such text" (null, or a
   * file missing from the archive) counts as nothing to parse.
   */
  private async fetchParseableContents(ref: RepositoryRef, head: string, delta: ChangedFile[], tree: TreeBlob[]): Promise<Map<string, string>> {
    const sizes = new Map(tree.map((file) => [file.path, file.size]));
    const wanted = delta.filter(
      (file) => file.status !== "removed" && isParseableSourceFile(file.path) && (sizes.get(file.path) ?? 0) <= MAX_PARSED_FILE_BYTES
    );
    if (wanted.length > ARCHIVE_THRESHOLD_FILES) {
      return this.github.getArchiveFiles(ref, head, new Set(wanted.map((file) => file.path)));
    }

    const contentByPath = new Map<string, string>();
    for (const file of wanted) {
      const content = await this.github.getFileContent(ref, file.blobSha);
      if (content !== null) contentByPath.set(file.path, content);
    }
    return contentByPath;
  }

  private async loadRepository(repositoryId: string): Promise<RepositoryRow | null> {
    const result = await this.pool.query<RepositoryRow>(
      `SELECT id, full_name, installation_id, state, head_sha, default_branch, history_completed_at FROM repositories WHERE id = $1`,
      [repositoryId]
    );
    return result.rows[0] ?? null;
  }

  private async clearError(repositoryId: string, repository: RepositoryRow): Promise<void> {
    await this.pool.query(`UPDATE repositories SET state = $2, sync_error = NULL, updated_at = now() WHERE id = $1 AND state = 'error'`, [
      repositoryId,
      repository.history_completed_at ? "live_webhook" : "indexed"
    ]);
  }

  private async setState(repositoryId: string, state: string): Promise<void> {
    await this.pool.query(`UPDATE repositories SET state = $2, updated_at = now() WHERE id = $1 AND state <> 'disabled'`, [repositoryId, state]);
  }
}

function importerFiles(paths: string[], tree: TreeBlob[]): ChangedFile[] {
  const wanted = new Set(paths);
  return tree
    .filter((file) => wanted.has(file.path))
    .map((file) => ({ path: file.path, blobSha: file.blobSha, status: "unchanged", additions: 0, deletions: 0, changes: 0 }));
}

function candidatesFor(path: string, contentByPath: ReadonlyMap<string, string>): string[] | undefined {
  const content = contentByPath.get(path);
  return content === undefined ? undefined : importCandidatesOf(path, content);
}

function toRepositoryRef(repository: RepositoryRow): RepositoryRef {
  const [owner, repo] = repository.full_name.split("/");
  return { installationId: Number(repository.installation_id), owner, repo };
}
