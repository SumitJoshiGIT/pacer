import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GraphStore, type TreeNodeInput } from "../pipeline/graph-store.js";
import { runMigrations } from "../migrate.js";
import { TEST_POSTGRES_URL, createTestDatabase, seedRepository } from "./test-db.js";

const file = (commitTreeId: string, path: string, nodeHash: string, status = "added"): TreeNodeInput => ({
  commitTreeId,
  nodeType: "file",
  path,
  nodeHash,
  metrics: { status }
});

describe.skipIf(!TEST_POSTGRES_URL)("GraphStore sync writes", () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let store: GraphStore;
  let repo: string;

  beforeEach(async () => {
    db = await createTestDatabase();
    const client = new Client({ connectionString: db.url });
    await client.connect();
    await runMigrations(client);
    await client.end();
    store = new GraphStore(db.pool);
    repo = await seedRepository(db.pool);
  });
  afterEach(() => db.drop());

  const apply = (expectedHeadSha: string | null, headSha: string, rows: [string, string, string?][]) =>
    store.applySyncDelta({
      repositoryId: repo,
      expectedHeadSha,
      headSha,
      defaultBranch: "main",
      buildNodes: (id) => rows.map(([path, hash, status]) => file(id, path, hash, status)),
      buildEdges: () => []
    });

  const cursor = async () => (await db.pool.query(`SELECT head_sha, default_branch FROM repositories WHERE id = $1`, [repo])).rows[0];
  const paths = async () => (await store.loadCurrentTree(repo)).map((f) => `${f.path}@${f.nodeHash}`);

  it("applies a delta and moves the cursor", async () => {
    await expect(apply(null, "A", [["a.ts", "1"]])).resolves.toBe(true);
    expect(await cursor()).toEqual({ head_sha: "A", default_branch: "main" });
    expect(await paths()).toEqual(["a.ts@1"]);
  });

  it("folds successive deltas in sync order", async () => {
    await apply(null, "A", [["a.ts", "1"], ["b.ts", "2"]]);
    await apply("A", "B", [["a.ts", "3", "modified"], ["b.ts", "2", "removed"]]);
    expect(await paths()).toEqual(["a.ts@3"]);
  });

  it("refuses a delta computed from a stale cursor and writes nothing", async () => {
    await apply(null, "A", [["a.ts", "1"]]);
    await expect(apply(null, "B", [["evil.ts", "9"]])).resolves.toBe(false);
    expect(await paths()).toEqual(["a.ts@1"]);
    expect((await cursor()).head_sha).toBe("A");
  });

  it("lets exactly one of two racing syncs win", async () => {
    const results = await Promise.all([apply(null, "A", [["a.ts", "1"]]), apply(null, "B", [["b.ts", "2"]])]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await paths()).toHaveLength(1);
  });

  it("survives force-pushing back to a sha already synced", async () => {
    await apply(null, "A", [["a.ts", "1"]]);
    await apply("A", "B", [["a.ts", "2", "modified"]]);
    await apply("B", "A", [["a.ts", "1", "modified"]]);
    expect(await paths()).toEqual(["a.ts@1"]);
  });

  it("advances the cursor without leaving a row for an empty delta", async () => {
    await apply(null, "A", [["a.ts", "1"]]);
    await apply("A", "B", []);
    expect((await cursor()).head_sha).toBe("B");
    const rows = await db.pool.query(`SELECT count(*)::int AS n FROM commit_trees WHERE kind = 'sync'`);
    expect(rows.rows[0].n).toBe(1);
  });

  it("rolls everything back when edge building throws", async () => {
    const failing = store.applySyncDelta({
      repositoryId: repo,
      expectedHeadSha: null,
      headSha: "A",
      defaultBranch: "main",
      buildNodes: (id) => [file(id, "a.ts", "1")],
      buildEdges: () => {
        throw new Error("boom");
      }
    });
    await expect(failing).rejects.toThrow("boom");
    expect(await paths()).toEqual([]);
    expect((await cursor()).head_sha).toBeNull();
  });

  it("offers edge building only live nodes from each path's newest row", async () => {
    await store.applySyncDelta({
      repositoryId: repo,
      expectedHeadSha: null,
      headSha: "A",
      defaultBranch: "main",
      buildNodes: (id) => [
        file(id, "a.ts", "1"),
        { commitTreeId: id, nodeType: "symbol", path: "a.ts", symbolName: "oldFn", nodeHash: "s1" },
        file(id, "b.ts", "2")
      ],
      buildEdges: () => []
    });
    let seen: string[] = [];
    await store.applySyncDelta({
      repositoryId: repo,
      expectedHeadSha: "A",
      headSha: "B",
      defaultBranch: "main",
      buildNodes: (id) => [
        file(id, "a.ts", "3", "modified"),
        { commitTreeId: id, nodeType: "symbol", path: "a.ts", symbolName: "newFn", nodeHash: "s2" },
        file(id, "b.ts", "2", "removed")
      ],
      buildEdges: (nodes) => {
        seen = nodes.map((n) => `${n.path}#${n.symbolName ?? ""}`).sort();
        return [];
      }
    });
    expect(seen).toEqual(["a.ts#", "a.ts#newFn"]);
  });

  it("records a commit once and doesn't refetch empty ones", async () => {
    const write = (paths: string[]) =>
      store.insertCommitDiff({
        repositoryId: repo,
        commitSha: "C",
        authoredAt: "2026-01-01T00:00:00Z",
        authorName: "Ada",
        authorEmail: "ada@x.io",
        buildNodes: (id) => paths.map((p) => file(id, p, "1"))
      });
    await write(["a.ts"]);
    await write(["a.ts", "dup.ts"]);
    const nodes = await db.pool.query(`SELECT count(*)::int AS n FROM tree_nodes`);
    expect(nodes.rows[0].n).toBe(1);
    expect(await store.findRecordedCommits(repo, ["C", "D"])).toEqual(new Set(["C"]));
  });

  it("keeps commit and PR rows out of the current tree", async () => {
    await apply(null, "A", [["a.ts", "1"]]);
    const { commitTreeId } = await store.upsertCommitTree({ repositoryId: repo, kind: "pr", commitSha: "A", parentSha: null });
    await store.upsertTreeNodes([file(commitTreeId, "feature.ts", "9")]);
    await store.insertCommitDiff({ repositoryId: repo, commitSha: "A", authoredAt: null, authorName: null, authorEmail: null, buildNodes: (id) => [file(id, "stale.ts", "8")] });
    expect(await paths()).toEqual(["a.ts@1"]);
  });
});
