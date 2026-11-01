import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeEntityEmbeddingId } from "../pipeline/embeddings.js";
import { GraphStore } from "../pipeline/graph-store.js";
import { runMigrations } from "../migrate.js";
import { DiscussionSyncer } from "../processors/discussion-sync.js";
import { TEST_POSTGRES_URL, createTestDatabase, seedRepository } from "./test-db.js";

vi.mock("../pipeline/pool.js", () => ({ pool: {} }));

const NOW = new Date("2026-06-01T12:00:00Z");
const issue = (number: number, isPullRequest = false, updatedAt = "2026-05-01T00:00:00Z") => ({
  id: number * 10,
  number,
  isPullRequest,
  title: `T${number}`,
  body: "body",
  updatedAt
});

describe.skipIf(!TEST_POSTGRES_URL)("DiscussionSyncer", () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let repo: string;
  const upsert = vi.fn();
  const github = {
    listIssues: vi.fn(),
    listIssueComments: vi.fn(),
    listReviewComments: vi.fn(),
    listPullRequestReviews: vi.fn()
  };
  let syncer: DiscussionSyncer;

  beforeEach(async () => {
    vi.resetAllMocks();
    vi.stubEnv("MOCK_EMBEDDINGS", "true");
    db = await createTestDatabase();
    const client = new Client({ connectionString: db.url });
    await client.connect();
    await runMigrations(client);
    await client.end();
    repo = await seedRepository(db.pool);
    github.listIssues.mockResolvedValue([]);
    github.listIssueComments.mockResolvedValue([]);
    github.listReviewComments.mockResolvedValue([]);
    github.listPullRequestReviews.mockResolvedValue([]);
    syncer = new DiscussionSyncer(db.pool, { upsert }, github as never);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await db.drop();
  });

  const cursor = async () => (await db.pool.query(`SELECT discussions_synced_at AS c FROM repositories WHERE id = $1`, [repo])).rows[0].c;
  const upserted = () => upsert.mock.calls.flatMap(([inputs]) => inputs);

  it("backfills one window on a first run and sets the cursor", async () => {
    await syncer.sync(repo, NOW);
    expect(github.listIssues.mock.calls[0][1]).toBe("2025-06-01T12:00:00.000Z");
    expect(await cursor()).toEqual(new Date("2026-06-01T11:59:00Z"));
  });

  it("resumes from the cursor on later runs", async () => {
    await db.pool.query(`UPDATE repositories SET discussions_synced_at = '2026-05-30T00:00:00Z'`);
    await syncer.sync(repo, NOW);
    expect(github.listIssues.mock.calls[0][1]).toBe("2026-05-30T00:00:00.000Z");
  });

  it("uses the same ids webhooks use", async () => {
    github.listIssues.mockResolvedValue([issue(1), issue(2, true)]);
    github.listIssueComments.mockResolvedValue([{ id: 5, body: "hi", updatedAt: "2026-05-01T00:00:00Z" }]);
    github.listPullRequestReviews.mockResolvedValue([{ id: 6, body: "lgtm", authorLogin: "a" }]);
    await syncer.sync(repo, NOW);
    expect(upserted().map((i: { embeddingId: string }) => i.embeddingId)).toEqual([
      computeEntityEmbeddingId(repo, "issue", "issue/1"),
      computeEntityEmbeddingId(repo, "pr", "pr/2"),
      computeEntityEmbeddingId(repo, "review", "review/6"),
      computeEntityEmbeddingId(repo, "comment", "comment/5")
    ]);
  });

  it("fetches reviews for PRs only", async () => {
    github.listIssues.mockResolvedValue([issue(1), issue(2, true)]);
    await syncer.sync(repo, NOW);
    expect(github.listPullRequestReviews.mock.calls.map((c) => c[1])).toEqual([2]);
  });

  it("skips items with no text", async () => {
    github.listIssueComments.mockResolvedValue([{ id: 5, body: "   ", updatedAt: "2026-05-01T00:00:00Z" }]);
    await syncer.sync(repo, NOW);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("batches embeddings", async () => {
    github.listIssues.mockResolvedValue(Array.from({ length: 300 }, (_, i) => issue(i + 1)));
    await syncer.sync(repo, NOW);
    expect(upsert.mock.calls.map(([inputs]) => inputs.length)).toEqual([128, 128, 44]);
  });

  it("leaves the cursor alone when embeddings aren't configured, so nothing is lost", async () => {
    vi.stubEnv("MOCK_EMBEDDINGS", "");
    vi.stubEnv("VOYAGE_API_KEY", "");
    await expect(syncer.sync(repo, NOW)).resolves.toBe("deferred");
    expect(github.listIssues).not.toHaveBeenCalled();
    expect(await cursor()).toBeNull();
  });

  it("leaves the cursor alone when a run fails partway", async () => {
    github.listIssues.mockResolvedValue([issue(1)]);
    upsert.mockRejectedValueOnce(new Error("voyage down"));
    await expect(syncer.sync(repo, NOW)).rejects.toThrow("voyage down");
    expect(await cursor()).toBeNull();
  });

  it("stops the cursor where a capped listing stopped", async () => {
    const capped = Array.from({ length: 5000 }, (_, i) => issue(i + 1, false, "2026-02-01T00:00:00Z"));
    github.listIssues.mockResolvedValue(capped);
    await syncer.sync(repo, NOW);
    expect(await cursor()).toEqual(new Date("2026-02-01T00:00:00Z"));
  });

  it("anchors review comments to the current file", async () => {
    const store = new GraphStore(db.pool);
    await store.applySyncDelta({
      repositoryId: repo,
      expectedHeadSha: null,
      headSha: "A",
      defaultBranch: "main",
      buildNodes: (id) => [{ commitTreeId: id, nodeType: "file", path: "src/a.ts", nodeHash: "1", metrics: { status: "added" } }],
      buildEdges: () => []
    });
    github.listReviewComments.mockResolvedValue([
      { id: 9, body: "nit", updatedAt: "2026-05-01T00:00:00Z", path: "src/a.ts", line: 3, startLine: 2, authorLogin: "ada" },
      { id: 10, body: "gone", updatedAt: "2026-05-01T00:00:00Z", path: "deleted.ts", line: 1, authorLogin: "ada" }
    ]);
    await syncer.sync(repo, NOW);

    const rows = await db.pool.query(`SELECT external_id, hunk_start_line, embedding_id FROM tree_node_discussions`);
    expect(rows.rows).toEqual([{ external_id: "9", hunk_start_line: 2, embedding_id: computeEntityEmbeddingId(repo, "review", "review-comment/9") }]);
  });

  describe("reconcileDeletions", () => {
    const ref = { installationId: 7, owner: "acme", repo: "widgets" };
    const seed = (key: string, sourceType = "comment") =>
      db.pool.query(
        `INSERT INTO embeddings (embedding_id, repo_id, source_type, metadata, text, vector)
         VALUES ($1, $2, $3, $4, 't', array_fill(0, ARRAY[1024])::vector)`,
        [`id-${key}`, repo, sourceType, JSON.stringify({ entityKey: key })]
      );
    const remaining = async () => (await db.pool.query(`SELECT metadata->>'entityKey' AS k FROM embeddings ORDER BY 1`)).rows.map((r) => r.k);
    const comment = (id: number) => ({ id, body: "b", updatedAt: "2026-05-01T00:00:00Z" });

    it("removes items GitHub no longer has", async () => {
      await seed("comment/1");
      await seed("comment/2");
      await seed("issue/3", "issue");
      github.listIssueComments.mockResolvedValue([comment(1)]);
      github.listIssues.mockResolvedValue([issue(3)]);

      await expect(syncer.reconcileDeletions(repo, ref, NOW)).resolves.toBe(1);
      expect(await remaining()).toEqual(["comment/1", "issue/3"]);
    });

    it("removes a deleted review comment's anchor too", async () => {
      const store = new GraphStore(db.pool);
      await store.applySyncDelta({
        repositoryId: repo,
        expectedHeadSha: null,
        headSha: "A",
        defaultBranch: "main",
        buildNodes: (id) => [{ commitTreeId: id, nodeType: "file", path: "a.ts", nodeHash: "1", metrics: { status: "added" } }],
        buildEdges: () => []
      });
      await store.insertDiscussion({ treeNodeId: (await store.findCurrentFileNodeId(repo, "a.ts"))!, source: "review_comment", externalId: "9" });
      await seed("review-comment/9", "review");

      await syncer.reconcileDeletions(repo, ref, NOW);

      expect((await db.pool.query(`SELECT count(*)::int AS n FROM tree_node_discussions`)).rows[0].n).toBe(0);
    });

    it("skips a stream whose listing hit the cap, rather than reading it as mass deletion", async () => {
      await seed("comment/1");
      github.listIssueComments.mockResolvedValue(Array.from({ length: 50_000 }, (_, i) => comment(i + 2)));
      await syncer.reconcileDeletions(repo, ref, NOW);
      expect(await remaining()).toEqual(["comment/1"]);
    });

    it("doesn't delete an item created while listing", async () => {
      github.listIssueComments.mockImplementation(async () => {
        await seed("comment/new");
        return [];
      });
      await syncer.reconcileDeletions(repo, ref, NOW);
      expect(await remaining()).toEqual(["comment/new"]);
    });

    it("leaves reviews and rows with no key alone", async () => {
      await seed("review/5", "review");
      await db.pool.query(`INSERT INTO embeddings (embedding_id, repo_id, source_type, metadata, text, vector) VALUES ('legacy', $1, 'comment', '{}', 't', array_fill(0, ARRAY[1024])::vector)`, [repo]);
      await syncer.reconcileDeletions(repo, ref, NOW);
      expect(await db.pool.query(`SELECT count(*)::int AS n FROM embeddings`)).toMatchObject({ rows: [{ n: 2 }] });
    });

    it("runs weekly from sync, not every run", async () => {
      await syncer.sync(repo, NOW);
      github.listIssues.mockClear();
      await syncer.sync(repo, new Date(NOW.getTime() + 60 * 60 * 1000));
      expect(github.listIssues).toHaveBeenCalledTimes(1);

      github.listIssues.mockClear();
      await syncer.sync(repo, new Date(NOW.getTime() + 8 * 24 * 60 * 60 * 1000));
      expect(github.listIssues).toHaveBeenCalledTimes(2);
    });
  });
});
