import { getPullRequestChangedFiles, type IngestionJob } from "@pacer/shared";
import { GraphStore, type DiscussionInput } from "../pipeline/graph-store.js";
import { toFileNode } from "../pipeline/graph-nodes.js";
import { enqueueRepositorySync } from "../pipeline/sync-queue.js";
import { EmbeddingPipeline, computeEntityEmbeddingId, discussionEmbeddingsConfigured } from "../pipeline/embeddings.js";
import { RepositoryResolver } from "../pipeline/repository-resolver.js";
import { pool } from "../pipeline/pool.js";
import type { IngestionNotificationIntent } from "../pipeline/notifier.js";

type GithubIngestionJob = IngestionJob;

const graphStore = new GraphStore(pool);
const embeddings = new EmbeddingPipeline();
const repositoryResolver = new RepositoryResolver(pool);

const ZERO_SHA = "0000000000000000000000000000000000000000";
const PR_TEXT_ACTIONS = new Set(["opened", "edited", "reopened"]);
const DISCUSSION_TEXT_ACTIONS = new Set(["opened", "created", "edited", "reopened", "submitted"]);

function parseRecord(payload: unknown): Record<string, unknown> {
  return payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
}

function splitOwnerRepo(fullName: string | null): [string, string] | null {
  if (!fullName) return null;
  const [owner, repo] = fullName.split("/");
  return owner && repo ? [owner, repo] : null;
}

/**
 * A default-branch push is only a hint that the head moved: the syncer reads
 * the real state from GitHub, so a lost webhook costs latency, not data.
 * Other branches stay out of the graph entirely; their work appears through
 * pull_request events, then here once merged.
 */
async function processPushEvent(job: GithubIngestionJob, repositoryId: string): Promise<boolean> {
  const payload = parseRecord(job.payload);
  const defaultBranch = parseRecord(payload.repository).default_branch;
  const isDefaultBranch = typeof defaultBranch === "string" && payload.ref === `refs/heads/${defaultBranch}`;
  if (!isDefaultBranch || payload.after === ZERO_SHA) {
    return false;
  }
  await enqueueRepositorySync(repositoryId, "push");
  return true;
}

function buildPushNotificationIntent(job: GithubIngestionJob, repositoryId: string): IngestionNotificationIntent {
  const payload = parseRecord(job.payload);
  const ref = typeof payload.ref === "string" ? payload.ref : "";
  const branch = ref.replace(/^refs\/heads\//, "") || "a branch";
  const commits = Array.isArray(payload.commits) ? payload.commits.length : undefined;
  const repoName = job.repositoryFullName ?? "a connected repository";

  return {
    repositoryId,
    title: "New commits pushed",
    message:
      commits !== undefined
        ? `${commits} commit${commits === 1 ? "" : "s"} pushed to ${repoName} on ${branch}.`
        : `New commits pushed to ${repoName} on ${branch}.`
  };
}

async function processPullRequestEvent(job: GithubIngestionJob, repositoryId: string): Promise<void> {
  const payload = parseRecord(job.payload);
  const pullRequest = parseRecord(payload.pull_request);
  const head = parseRecord(pullRequest.head);
  const base = parseRecord(pullRequest.base);

  const headSha = typeof head.sha === "string" ? head.sha : null;
  const baseSha = typeof base.sha === "string" ? base.sha : null;
  const title = typeof pullRequest.title === "string" ? pullRequest.title : "";
  const body = typeof pullRequest.body === "string" ? pullRequest.body : "";

  console.log("[worker][github] pull_request event accepted", {
    deliveryId: job.deliveryId,
    repository: job.repositoryFullName,
    action: job.action,
    pr: job.entityId,
    baseSha,
    headSha
  });

  // Recompute the code graph on "opened" (a fresh PR's diff IS its changed-files
  // list — no reason to wait for a synchronize) and on "synchronize" (head.sha
  // changed). Every other action (labeled, closed, review_requested, ...) is
  // metadata churn with no new diff to fetch.
  if ((job.action === "opened" || job.action === "synchronize") && headSha) {
    // No per-commit author is available in the PR webhook payload itself
    // (that requires a separate commits-list API call) — pull_request.user
    // is a best-effort proxy (the PR's opener), not necessarily who
    // authored this specific commit. updated_at is used the same way, as an
    // approximate authored_at. Both are clearly named so this doesn't read
    // as more precise than it is.
    const prUser = parseRecord(pullRequest.user);
    const { commitTreeId } = await graphStore.upsertCommitTree({
      repositoryId,
      kind: "pr",
      commitSha: headSha,
      parentSha: baseSha,
      authoredAt: typeof pullRequest.updated_at === "string" ? pullRequest.updated_at : undefined,
      authorName: typeof prUser.login === "string" ? prUser.login : null,
      authorEmail: null
    });

    if (job.installationId !== null && typeof pullRequest.number === "number") {
      const ownerRepo = splitOwnerRepo(job.repositoryFullName);
      if (ownerRepo) {
        const [owner, repo] = ownerRepo;
        const changedFiles = await getPullRequestChangedFiles(job.installationId, owner, repo, pullRequest.number);
        await graphStore.upsertTreeNodes(
          changedFiles.map((file) => toFileNode(commitTreeId, repositoryId, headSha, file))
        );
      }
    }
  }

  // Only actions that can change the text. Everything else (labeled, closed,
  // synchronize, ...) would re-embed identical content.
  if (!PR_TEXT_ACTIONS.has(job.action ?? "") || typeof pullRequest.number !== "number") {
    return;
  }
  if (!discussionEmbeddingsConfigured()) {
    console.log("[worker][github] embeddings deferred; the discussion sync will backfill this", { deliveryId: job.deliveryId, pr: job.entityId });
    return;
  }
  await embeddings.upsert([
    {
      embeddingId: computeEntityEmbeddingId(repositoryId, "pr", `pr/${pullRequest.number}`),
      repoId: repositoryId,
      sourceType: "pr",
      metadata: { repo: job.repositoryFullName, pr: job.entityId, action: job.action, entityKey: `pr/${pullRequest.number}` },
      text: `${title}\n\n${body}`
    }
  ]);
}

function buildPullRequestNotificationIntent(
  job: GithubIngestionJob,
  repositoryId: string
): IngestionNotificationIntent | null {
  if (job.action !== "opened" && job.action !== "synchronize") {
    return null;
  }
  const payload = parseRecord(job.payload);
  const pullRequest = parseRecord(payload.pull_request);
  const title = typeof pullRequest.title === "string" ? pullRequest.title : `PR #${job.entityId ?? "?"}`;
  const repoName = job.repositoryFullName ?? "a connected repository";

  return job.action === "opened"
    ? { repositoryId, title: "New pull request opened", message: `#${job.entityId ?? "?"} "${title}" opened in ${repoName}.` }
    : { repositoryId, title: "Pull request updated", message: `New commits pushed to #${job.entityId ?? "?"} "${title}" in ${repoName}.` };
}

/**
 * Pulls embeddable text straight out of the webhook payload — GitHub sends
 * it inline for all four of these event types, no API call needed.
 */
function extractIssueLikeText(job: GithubIngestionJob): string | undefined {
  const payload = parseRecord(job.payload);
  switch (job.eventType) {
    case "issues": {
      const issue = parseRecord(payload.issue);
      const title = typeof issue.title === "string" ? issue.title : "";
      const body = typeof issue.body === "string" ? issue.body : "";
      const text = `${title}\n\n${body}`.trim();
      return text.length > 0 ? text : undefined;
    }
    case "issue_comment":
    case "pull_request_review_comment": {
      const comment = parseRecord(payload.comment);
      return typeof comment.body === "string" && comment.body.length > 0 ? comment.body : undefined;
    }
    case "pull_request_review": {
      const review = parseRecord(payload.review);
      return typeof review.body === "string" && review.body.length > 0 ? review.body : undefined;
    }
    default:
      return undefined;
  }
}

/**
 * FR-5.1 (Chapter 16 Design 1) — anchors a review comment to the code
 * section it's actually about. Only pull_request_review_comment carries a
 * real path/line: issue_comment and pull_request_review are conversation-
 * level, with nothing to anchor to. Runs unconditionally (no VOYAGE_API_KEY
 * gate) — this is structural graph data, not an LLM call, same reasoning
 * that keeps toTreeNodeInput's embeddingId computation ungated elsewhere in
 * this file.
 */
async function processReviewCommentDiscussion(job: GithubIngestionJob, repositoryId: string, embeddingId: string): Promise<void> {
  const payload = parseRecord(job.payload);
  const comment = parseRecord(payload.comment);
  const pullRequest = parseRecord(payload.pull_request);
  const head = parseRecord(pullRequest.head);

  const path = typeof comment.path === "string" ? comment.path : null;
  const headSha = typeof head.sha === "string" ? head.sha : null;
  const externalId = typeof comment.id === "number" ? String(comment.id) : null;

  if (!path || !headSha || !externalId) {
    console.warn("[worker][github] review comment missing path/head sha/id — skipping discussion anchor", {
      deliveryId: job.deliveryId
    });
    return;
  }

  // embeddingId is computed once by the caller (processIssueLikeEvent) and
  // passed in here, rather than computed independently — this discussion
  // anchor and the embeddings row for the same review comment must share one
  // real id, or graph traversal can never join them back together.
  const treeNodeId = (await graphStore.findTreeNodeId(repositoryId, headSha, path)) ?? (await graphStore.findCurrentFileNodeId(repositoryId, path));
  if (!treeNodeId) {
    console.warn("[worker][github] no tree_node found for review comment's path — skipping discussion anchor", {
      deliveryId: job.deliveryId,
      path,
      headSha
    });
    return;
  }

  const user = parseRecord(comment.user);
  const hunkStartLine = typeof comment.start_line === "number" ? comment.start_line : typeof comment.line === "number" ? comment.line : null;
  const hunkEndLine = typeof comment.line === "number" ? comment.line : null;

  const discussion: DiscussionInput = {
    treeNodeId,
    source: "review_comment",
    externalId,
    hunkStartLine,
    hunkEndLine,
    authorName: typeof user.login === "string" ? user.login : null,
    authorEmail: null,
    embeddingId
  };
  await graphStore.insertDiscussion(discussion);
}

async function processIssueLikeEvent(job: GithubIngestionJob, repositoryId: string): Promise<void> {
  console.log("[worker][github] issue/discussion event accepted", {
    deliveryId: job.deliveryId,
    repository: job.repositoryFullName,
    eventType: job.eventType,
    action: job.action,
    entityId: job.entityId
  });

  const sourceType = job.eventType === "issues" ? "issue" : job.eventType.includes("review") ? "review" : "comment";
  const entityKey = discussionEntityKey(job);
  if (entityKey === null) {
    console.warn("[worker][github] discussion event has no stable id; skipping", { deliveryId: job.deliveryId, eventType: job.eventType });
    return;
  }
  // One id shared by the discussion anchor and the embeddings row, or graph
  // traversal could never join them back together.
  const embeddingId = computeEntityEmbeddingId(repositoryId, sourceType, entityKey);

  if (job.action === "deleted") {
    await embeddings.delete(embeddingId);
    if (job.eventType === "pull_request_review_comment") {
      await graphStore.deleteDiscussion("review_comment", entityKey.slice("review-comment/".length));
    }
    return;
  }

  if (job.eventType === "pull_request_review_comment") {
    await processReviewCommentDiscussion(job, repositoryId, embeddingId);
  }

  if (!DISCUSSION_TEXT_ACTIONS.has(job.action ?? "")) {
    return;
  }
  if (!discussionEmbeddingsConfigured()) {
    console.log("[worker][github] embeddings deferred; the discussion sync will backfill this", { deliveryId: job.deliveryId, eventType: job.eventType });
    return;
  }

  await embeddings.upsert([
    {
      embeddingId,
      repoId: repositoryId,
      sourceType,
      metadata: { repo: job.repositoryFullName, eventType: job.eventType, action: job.action, entityId: job.entityId, entityKey },
      text: extractIssueLikeText(job)
    }
  ]);
}

/** Keys match processors/discussion-sync.ts, so webhook and backfill converge. */
function discussionEntityKey(job: GithubIngestionJob): string | null {
  const payload = parseRecord(job.payload);
  const idOf = (value: unknown, field: "id" | "number"): unknown => parseRecord(value)[field];
  const key = (prefix: string, id: unknown): string | null => (typeof id === "number" ? `${prefix}/${id}` : null);
  switch (job.eventType) {
    case "issues":
      return key("issue", idOf(payload.issue, "number"));
    case "issue_comment":
      return key("comment", idOf(payload.comment, "id"));
    case "pull_request_review":
      return key("review", idOf(payload.review, "id"));
    case "pull_request_review_comment":
      return key("review-comment", idOf(payload.comment, "id"));
    default:
      return null;
  }
}

export async function processGithubEvent(job: GithubIngestionJob): Promise<IngestionNotificationIntent | null> {
  // installation / installation_repositories are allowlist-sync events —
  // apps/api's GithubService.syncInstallationRepos already owns caching
  // available_repos for them. They carry no discussion/code text to embed
  // and may be installation-scoped rather than tied to one connected repo
  // (job.repositoryId can be null), so they never reach resolveRepositoryId
  // or the embedding-shaped processIssueLikeEvent at all.
  if (job.eventType === "installation" || job.eventType === "installation_repositories") {
    console.log("[worker][github] installation event acknowledged (no graph/embedding work)", {
      deliveryId: job.deliveryId,
      eventType: job.eventType,
      installationId: job.installationId
    });
    return null;
  }

  if (job.eventType === "create" || job.eventType === "delete") {
    // GitHub's lightweight ref-lifecycle events for branch/tag creation and
    // deletion, sent alongside (not instead of) the corresponding `push`
    // event — which already covers both cases via before/after zero-SHA in
    // processPushEvent, with real graph writes. These carry no diff data of
    // their own (just ref/ref_type), so there's nothing left to do here.
    console.log("[worker][github] ref lifecycle event acknowledged (no graph/embedding work)", {
      deliveryId: job.deliveryId,
      eventType: job.eventType,
      repositoryFullName: job.repositoryFullName
    });
    return null;
  }

  const repositoryId = await repositoryResolver.resolveRepositoryId(job.repositoryId);
  if (repositoryId === null) {
    console.warn("[worker][github] no connected repositories row for this event; skipping", {
      deliveryId: job.deliveryId,
      eventType: job.eventType,
      githubRepoId: job.repositoryId,
      repositoryFullName: job.repositoryFullName
    });
    return null;
  }

  if (job.eventType === "push") {
    const enqueued = await processPushEvent(job, repositoryId);
    return enqueued ? buildPushNotificationIntent(job, repositoryId) : null;
  }

  if (job.eventType === "pull_request") {
    await processPullRequestEvent(job, repositoryId);
    return buildPullRequestNotificationIntent(job, repositoryId);
  }

  if (
    job.eventType === "issues" ||
    job.eventType === "issue_comment" ||
    job.eventType === "pull_request_review" ||
    job.eventType === "pull_request_review_comment"
  ) {
    await processIssueLikeEvent(job, repositoryId);
    return null;
  }

  throw new Error(`Unsupported GitHub event type: ${job.eventType}`);
}
