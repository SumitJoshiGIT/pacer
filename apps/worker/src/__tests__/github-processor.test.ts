import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IngestionJob } from "@pacer/shared";

const resolveRepositoryId = vi.fn();
const upsertCommitTree = vi.fn();
const upsertTreeNodes = vi.fn();
const findTreeNodeId = vi.fn();
const insertDiscussion = vi.fn();
const embeddingsUpsert = vi.fn();
const computeEntityEmbeddingId = vi.fn();
const embeddingsDelete = vi.fn();
const findCurrentFileNodeId = vi.fn();
const deleteDiscussion = vi.fn();
const enqueueRepositorySync = vi.fn();
const getPullRequestChangedFiles = vi.fn();

vi.mock("../pipeline/pool.js", () => ({ pool: {} }));
vi.mock("../pipeline/repository-resolver.js", () => ({
  RepositoryResolver: vi.fn().mockImplementation(function RepositoryResolver() {
    return { resolveRepositoryId };
  })
}));
vi.mock("../pipeline/graph-store.js", () => ({
  GraphStore: vi.fn().mockImplementation(function GraphStore() {
    return { upsertCommitTree, upsertTreeNodes, findTreeNodeId, findCurrentFileNodeId, insertDiscussion, deleteDiscussion };
  })
}));
vi.mock("../pipeline/embeddings.js", () => ({
  EmbeddingPipeline: vi.fn().mockImplementation(function EmbeddingPipeline() {
    return { upsert: embeddingsUpsert, delete: embeddingsDelete };
  }),
  computeEntityEmbeddingId,
  discussionEmbeddingsConfigured: () => Boolean(process.env.VOYAGE_API_KEY) || process.env.MOCK_EMBEDDINGS === "true"
}));
vi.mock("../pipeline/sync-queue.js", () => ({ enqueueRepositorySync }));
vi.mock("../pipeline/graph-nodes.js", () => ({
  toFileNode: (commitTreeId: string, _repo: string, _sha: string, file: { path: string; blobSha: string; status: string; previousPath?: string }) => ({
    commitTreeId,
    nodeType: "file",
    path: file.path,
    nodeHash: file.blobSha,
    metrics: { status: file.status }
  })
}));
vi.mock("@pacer/shared", () => ({ getPullRequestChangedFiles }));

const { processGithubEvent } = await import("../processors/github.js");

function makeJob(overrides: Partial<IngestionJob> = {}): IngestionJob {
  return {
    source: "github",
    eventType: "push",
    action: null,
    tenantId: "tenant-1",
    deliveryId: "delivery-1",
    idempotencyKey: "delivery-1",
    repositoryId: 42,
    repositoryFullName: "acme/widgets",
    installationId: null,
    entityId: null,
    payload: {},
    receivedAt: new Date().toISOString(),
    ...overrides
  };
}

const discussionEvents = [
  ["issues", "opened", { issue: { number: 1, title: "t", body: "b" } }],
  ["issue_comment", "created", { comment: { id: 2, body: "b" } }],
  ["pull_request_review", "submitted", { review: { id: 3, body: "b" } }],
  ["pull_request_review_comment", "created", { comment: { id: 4, body: "b" } }]
] as const;

describe("processGithubEvent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    computeEntityEmbeddingId.mockReturnValue("computed-embedding-id");
    findCurrentFileNodeId.mockResolvedValue(null);
    resolveRepositoryId.mockResolvedValue("repo-uuid-1");
    upsertCommitTree.mockResolvedValue({ commitTreeId: "tree-1" });
    upsertTreeNodes.mockResolvedValue(undefined);
    findTreeNodeId.mockResolvedValue(null);
    insertDiscussion.mockResolvedValue(undefined);
    embeddingsUpsert.mockResolvedValue(undefined);
    enqueueRepositorySync.mockResolvedValue(undefined);
    getPullRequestChangedFiles.mockResolvedValue([]);
  });

  it("returns null for installation events without resolving a repository", async () => {
    const result = await processGithubEvent(makeJob({ eventType: "installation" }));
    expect(result).toBeNull();
    expect(resolveRepositoryId).not.toHaveBeenCalled();
  });

  it("returns null for installation_repositories events too", async () => {
    const result = await processGithubEvent(makeJob({ eventType: "installation_repositories" }));
    expect(result).toBeNull();
    expect(resolveRepositoryId).not.toHaveBeenCalled();
  });

  it("returns null for create (ref lifecycle) events without resolving a repository", async () => {
    const result = await processGithubEvent(makeJob({ eventType: "create" }));
    expect(result).toBeNull();
    expect(resolveRepositoryId).not.toHaveBeenCalled();
  });

  it("returns null for delete (ref lifecycle) events without resolving a repository", async () => {
    const result = await processGithubEvent(makeJob({ eventType: "delete" }));
    expect(result).toBeNull();
    expect(resolveRepositoryId).not.toHaveBeenCalled();
  });

  it("returns null when the repository is not connected yet", async () => {
    resolveRepositoryId.mockResolvedValue(null);
    const result = await processGithubEvent(makeJob({ eventType: "push" }));
    expect(result).toBeNull();
    expect(upsertCommitTree).not.toHaveBeenCalled();
  });

  describe("push events", () => {
    const push = (payload: Record<string, unknown>) =>
      makeJob({ eventType: "push", payload: { ref: "refs/heads/main", after: "abc", repository: { default_branch: "main" }, commits: [{}], ...payload } });

    it("enqueues a sync for a default-branch push and notifies", async () => {
      const intent = await processGithubEvent(push({}));
      expect(enqueueRepositorySync).toHaveBeenCalledWith("repo-uuid-1", "push");
      expect(intent).toEqual({ repositoryId: "repo-uuid-1", title: "New commits pushed", message: "1 commit pushed to acme/widgets on main." });
    });

    it("writes nothing to the graph itself", async () => {
      await processGithubEvent(push({}));
      expect(upsertCommitTree).not.toHaveBeenCalled();
      expect(upsertTreeNodes).not.toHaveBeenCalled();
    });

    it("ignores pushes to other branches", async () => {
      await expect(processGithubEvent(push({ ref: "refs/heads/feature" }))).resolves.toBeNull();
      expect(enqueueRepositorySync).not.toHaveBeenCalled();
    });

    it("ignores a default-branch deletion", async () => {
      await expect(processGithubEvent(push({ after: "0000000000000000000000000000000000000000" }))).resolves.toBeNull();
      expect(enqueueRepositorySync).not.toHaveBeenCalled();
    });

    it("propagates an enqueue failure so the job retries", async () => {
      enqueueRepositorySync.mockRejectedValueOnce(new Error("redis down"));
      await expect(processGithubEvent(push({}))).rejects.toThrow("redis down");
    });
  });

  it("returns a 'New pull request opened' intent and populates tree_nodes when a head sha is present", async () => {
    getPullRequestChangedFiles.mockResolvedValue([
      { path: "src/feature.ts", status: "added", additions: 20, deletions: 0, changes: 20, blobSha: "blob-feature" }
    ]);

    const result = await processGithubEvent(
      makeJob({
        eventType: "pull_request",
        action: "opened",
        entityId: "7",
        installationId: 555,
        payload: {
          pull_request: {
            number: 7,
            title: "Add feature",
            body: "desc",
            head: { sha: "head-sha" },
            base: { sha: "base-sha" }
          }
        }
      })
    );

    expect(upsertCommitTree).toHaveBeenCalledWith(
      expect.objectContaining({ repositoryId: "repo-uuid-1", commitSha: "head-sha", parentSha: "base-sha" })
    );
    expect(getPullRequestChangedFiles).toHaveBeenCalledWith(555, "acme", "widgets", 7);
    expect(upsertTreeNodes).toHaveBeenCalledWith([
      expect.objectContaining({ path: "src/feature.ts", nodeHash: "blob-feature" })
    ]);
    expect(result).toEqual({
      repositoryId: "repo-uuid-1",
      title: "New pull request opened",
      message: '#7 "Add feature" opened in acme/widgets.'
    });
  });

  it("does not recompute the graph for 'opened' when no head sha is present", async () => {
    await processGithubEvent(
      makeJob({
        eventType: "pull_request",
        action: "opened",
        entityId: "7",
        payload: { pull_request: { number: 7, title: "Add feature", body: "desc", head: {}, base: {} } }
      })
    );

    expect(upsertCommitTree).not.toHaveBeenCalled();
    expect(getPullRequestChangedFiles).not.toHaveBeenCalled();
  });

  it("returns a 'Pull request updated' intent and recomputes the graph when action is 'synchronize'", async () => {
    getPullRequestChangedFiles.mockResolvedValue([]);

    const result = await processGithubEvent(
      makeJob({
        eventType: "pull_request",
        action: "synchronize",
        entityId: "7",
        installationId: 555,
        payload: {
          pull_request: { number: 7, title: "Add feature", body: "desc", head: { sha: "head-sha" }, base: { sha: "base-sha" } }
        }
      })
    );

    expect(upsertCommitTree).toHaveBeenCalledWith(
      expect.objectContaining({ repositoryId: "repo-uuid-1", commitSha: "head-sha", parentSha: "base-sha" })
    );
    expect(getPullRequestChangedFiles).toHaveBeenCalledWith(555, "acme", "widgets", 7);
    expect(result).toEqual({
      repositoryId: "repo-uuid-1",
      title: "Pull request updated",
      message: 'New commits pushed to #7 "Add feature" in acme/widgets.'
    });
  });

  it("uses pull_request.user.login as a best-effort author (no email) on synchronize", async () => {
    getPullRequestChangedFiles.mockResolvedValue([]);

    await processGithubEvent(
      makeJob({
        eventType: "pull_request",
        action: "synchronize",
        entityId: "7",
        installationId: 555,
        payload: {
          pull_request: {
            number: 7,
            title: "Add feature",
            body: "desc",
            head: { sha: "head-sha" },
            base: { sha: "base-sha" },
            updated_at: "2026-02-02T00:00:00Z",
            user: { login: "sumitjoshigit" }
          }
        }
      })
    );

    expect(upsertCommitTree).toHaveBeenCalledWith(
      expect.objectContaining({
        authoredAt: "2026-02-02T00:00:00Z",
        authorName: "sumitjoshigit",
        authorEmail: null
      })
    );
  });

  it("returns null for any other pull_request action (e.g. 'edited') and does not touch the graph", async () => {
    const result = await processGithubEvent(
      makeJob({
        eventType: "pull_request",
        action: "edited",
        entityId: "7",
        payload: { pull_request: { number: 7, title: "Add feature", body: "desc", head: { sha: "head-sha" }, base: {} } }
      })
    );

    expect(result).toBeNull();
    expect(upsertCommitTree).not.toHaveBeenCalled();
  });

  describe("review comment discussion anchoring (FR-5.1)", () => {
    function reviewCommentJob(overrides: Partial<IngestionJob> = {}) {
      return makeJob({
        eventType: "pull_request_review_comment",
        action: "created",
        payload: {
          comment: { id: 999, body: "nit", path: "src/a.ts", line: 12, start_line: 10, user: { login: "octocat" } },
          pull_request: { head: { sha: "head-sha" } }
        },
        ...overrides
      });
    }

    it("anchors the comment to its tree_node, regardless of VOYAGE_API_KEY", async () => {
      findTreeNodeId.mockResolvedValue("node-1");

      await processGithubEvent(reviewCommentJob());

      expect(findTreeNodeId).toHaveBeenCalledWith("repo-uuid-1", "head-sha", "src/a.ts");
      expect(insertDiscussion).toHaveBeenCalledWith({
        treeNodeId: "node-1",
        source: "review_comment",
        externalId: "999",
        hunkStartLine: 10,
        hunkEndLine: 12,
        authorName: "octocat",
        authorEmail: null,
        embeddingId: "computed-embedding-id"
      });
    });

    it("falls back to the file's current node when the PR head was never recorded", async () => {
      findCurrentFileNodeId.mockResolvedValue("current-node");

      await processGithubEvent(reviewCommentJob());

      expect(findCurrentFileNodeId).toHaveBeenCalledWith("repo-uuid-1", "src/a.ts");
      expect(insertDiscussion).toHaveBeenCalledWith(expect.objectContaining({ treeNodeId: "current-node" }));
    });

    it("skips cleanly when the file exists in neither place", async () => {
      await processGithubEvent(reviewCommentJob());

      expect(insertDiscussion).not.toHaveBeenCalled();
    });

    it("skips cleanly when the comment payload is missing path/head sha/id", async () => {
      await processGithubEvent(makeJob({ eventType: "pull_request_review_comment", payload: {} }));

      expect(findTreeNodeId).not.toHaveBeenCalled();
      expect(insertDiscussion).not.toHaveBeenCalled();
    });

    it("does not anchor issue_comment or pull_request_review — neither carries a path/line", async () => {
      await processGithubEvent(makeJob({ eventType: "issue_comment", payload: { comment: { id: 1, body: "hi" } } }));
      await processGithubEvent(makeJob({ eventType: "pull_request_review", payload: { review: { id: 2, body: "lgtm" } } }));

      expect(findTreeNodeId).not.toHaveBeenCalled();
      expect(insertDiscussion).not.toHaveBeenCalled();
    });

    it("shares one entity-keyed id between the discussion anchor and the embeddings row", async () => {
      vi.stubEnv("MOCK_EMBEDDINGS", "true");
      findTreeNodeId.mockResolvedValue("node-1");

      await processGithubEvent(reviewCommentJob());

      expect(computeEntityEmbeddingId).toHaveBeenCalledTimes(1);
      expect(computeEntityEmbeddingId).toHaveBeenCalledWith("repo-uuid-1", "review", "review-comment/999");
      expect(insertDiscussion.mock.calls[0][0].embeddingId).toBe(embeddingsUpsert.mock.calls[0][0][0].embeddingId);
    });
  });

  describe("discussion identity and lifecycle", () => {
    const issue = (action: string) => makeJob({ eventType: "issues", action, payload: { issue: { number: 12, title: "t", body: "b" } } });

    it("keys an item the same across deliveries, so edits update one row", async () => {
      vi.stubEnv("MOCK_EMBEDDINGS", "true");
      await processGithubEvent({ ...issue("opened"), deliveryId: "d1" });
      await processGithubEvent({ ...issue("edited"), deliveryId: "d2" });
      expect(computeEntityEmbeddingId.mock.calls).toEqual([
        ["repo-uuid-1", "issue", "issue/12"],
        ["repo-uuid-1", "issue", "issue/12"]
      ]);
    });

    it("doesn't re-embed on actions that can't change the text", async () => {
      vi.stubEnv("MOCK_EMBEDDINGS", "true");
      await processGithubEvent(issue("labeled"));
      await processGithubEvent(makeJob({ eventType: "pull_request", action: "closed", payload: { pull_request: { number: 7, title: "t", head: {}, base: {} } } }));
      expect(embeddingsUpsert).not.toHaveBeenCalled();
    });

    it("removes the embedding when the item is deleted", async () => {
      vi.stubEnv("MOCK_EMBEDDINGS", "true");
      await processGithubEvent(issue("deleted"));
      expect(embeddingsDelete).toHaveBeenCalledWith("computed-embedding-id");
      expect(embeddingsUpsert).not.toHaveBeenCalled();
    });

    it("removes a deleted review comment's anchor with its embedding", async () => {
      await processGithubEvent(makeJob({ eventType: "pull_request_review_comment", action: "deleted", payload: { comment: { id: 999 } } }));
      expect(embeddingsDelete).toHaveBeenCalled();
      expect(deleteDiscussion).toHaveBeenCalledWith("review_comment", "999");
    });

    it("stores the entity key, so deletions can be reconciled later", async () => {
      vi.stubEnv("MOCK_EMBEDDINGS", "true");
      await processGithubEvent(issue("opened"));
      expect(embeddingsUpsert.mock.calls[0][0][0].metadata.entityKey).toBe("issue/12");
    });

    it("skips a discussion event with no stable id", async () => {
      vi.stubEnv("MOCK_EMBEDDINGS", "true");
      await processGithubEvent(makeJob({ eventType: "issues", action: "opened", payload: {} }));
      expect(embeddingsUpsert).not.toHaveBeenCalled();
    });
  });

  describe("embeddings deferral (VOYAGE_API_KEY guard)", () => {
    it("skips the PR title/body embedding when VOYAGE_API_KEY is not set", async () => {
      await processGithubEvent(
        makeJob({
          eventType: "pull_request",
          action: "edited",
          entityId: "7",
          payload: { pull_request: { number: 7, title: "Add feature", body: "desc", head: {}, base: {} } }
        })
      );
      expect(embeddingsUpsert).not.toHaveBeenCalled();
    });

    it("embeds the PR title/body when VOYAGE_API_KEY is set", async () => {
      vi.stubEnv("VOYAGE_API_KEY", "test-key");
      await processGithubEvent(
        makeJob({
          eventType: "pull_request",
          action: "edited",
          entityId: "7",
          payload: { pull_request: { number: 7, title: "Add feature", body: "desc", head: {}, base: {} } }
        })
      );
      expect(embeddingsUpsert).toHaveBeenCalled();
    });

    it.each(discussionEvents)(
      "skips embedding for %s events when VOYAGE_API_KEY is not set",
      async (eventType, action, payload) => {
        const result = await processGithubEvent(makeJob({ eventType, action, payload }));
        expect(result).toBeNull();
        expect(embeddingsUpsert).not.toHaveBeenCalled();
      }
    );

    it.each(discussionEvents)(
      "embeds %s events when VOYAGE_API_KEY is set",
      async (eventType, action, payload) => {
        vi.stubEnv("VOYAGE_API_KEY", "test-key");
        const result = await processGithubEvent(makeJob({ eventType, action, payload }));
        expect(result).toBeNull();
        expect(embeddingsUpsert).toHaveBeenCalled();
      }
    );

    it("embeds the PR title/body when MOCK_EMBEDDINGS=true, even without a VOYAGE_API_KEY", async () => {
      vi.stubEnv("MOCK_EMBEDDINGS", "true");
      await processGithubEvent(
        makeJob({
          eventType: "pull_request",
          action: "edited",
          entityId: "7",
          payload: { pull_request: { number: 7, title: "Add feature", body: "desc", head: {}, base: {} } }
        })
      );
      expect(embeddingsUpsert).toHaveBeenCalled();
    });

    it.each(discussionEvents)(
      "embeds %s events when MOCK_EMBEDDINGS=true, even without a VOYAGE_API_KEY",
      async (eventType, action, payload) => {
        vi.stubEnv("MOCK_EMBEDDINGS", "true");
        const result = await processGithubEvent(makeJob({ eventType, action, payload }));
        expect(result).toBeNull();
        expect(embeddingsUpsert).toHaveBeenCalled();
      }
    );
  });
});
