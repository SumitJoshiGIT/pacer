import { foldOwnership } from "@pacer/shared";
import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "../migrate.js";
import { GraphStore } from "../pipeline/graph-store.js";
import { MAX_HISTORY_COMMITS, RepositorySyncer } from "../processors/repository-sync.js";
import { FakeGithub } from "./fake-github.js";
import { TEST_POSTGRES_URL, createTestDatabase, seedRepository } from "./test-db.js";

describe.skipIf(!TEST_POSTGRES_URL)("RepositorySyncer.sync", () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let github: FakeGithub;
  let syncer: RepositorySyncer;
  let store: GraphStore;
  let repo: string;

  beforeEach(async () => {
    db = await createTestDatabase();
    const client = new Client({ connectionString: db.url });
    await client.connect();
    await runMigrations(client);
    await client.end();
    github = new FakeGithub();
    store = new GraphStore(db.pool);
    syncer = new RepositorySyncer(db.pool, github.api);
    repo = await seedRepository(db.pool);
  });
  afterEach(() => db.drop());

  const tree = async () => (await store.loadCurrentTree(repo)).map((f) => f.path);
  const row = async () => (await db.pool.query(`SELECT head_sha, state, default_branch FROM repositories WHERE id = $1`, [repo])).rows[0];

  /** Whatever happened, the stored tree must equal GitHub's. */
  async function expectConverged(): Promise<void> {
    const real = (await github.api.getRepositoryTree({} as never, github.head!)).map((f) => `${f.path}@${f.blobSha}`).sort();
    const stored = (await store.loadCurrentTree(repo)).map((f) => `${f.path}@${f.nodeHash}`).sort();
    expect(stored).toEqual(real);
    expect((await row()).head_sha).toBe(github.head);
  }

  it("indexes the whole repo on a fresh start", async () => {
    github.commit("A", { "src/a.ts": "export function a() {}", "README.md": "# hi" });
    await expect(syncer.sync(repo)).resolves.toBe("synced");
    await expectConverged();
    expect(await row()).toMatchObject({ state: "indexed", default_branch: "main" });
  });

  it("does nothing when already at head", async () => {
    github.commit("A", { "a.ts": "1" });
    await syncer.sync(repo);
    github.api.getRepositoryTree.mockClear();
    await expect(syncer.sync(repo)).resolves.toBe("current");
    expect(github.api.getRepositoryTree).not.toHaveBeenCalled();
  });

  it("handles an empty repository without failing", async () => {
    await expect(syncer.sync(repo)).resolves.toBe("empty");
    expect(await row()).toMatchObject({ head_sha: null, state: "indexed" });
  });

  it("recovers from 'error' on the next run even if the head never moved", async () => {
    github.commit("A", { "a.ts": "1" });
    await syncer.sync(repo);
    await db.pool.query(`UPDATE repositories SET state = 'error', sync_error = 'boom' WHERE id = $1`, [repo]);

    await expect(syncer.sync(repo)).resolves.toBe("current");
    const after = await db.pool.query(`SELECT state, sync_error FROM repositories WHERE id = $1`, [repo]);
    expect(after.rows[0]).toEqual({ state: "indexed", sync_error: null });
  });

  it("skips disabled repositories and unknown ids", async () => {
    await db.pool.query(`UPDATE repositories SET state = 'disabled' WHERE id = $1`, [repo]);
    await expect(syncer.sync(repo)).resolves.toBe("disabled");
    await expect(syncer.sync("00000000-0000-0000-0000-000000000000")).resolves.toBe("disabled");
    expect(github.api.getDefaultBranch).not.toHaveBeenCalled();
  });

  it("converges after several missed pushes in one run", async () => {
    github.commit("A", { "a.ts": "1", "b.ts": "2" });
    await syncer.sync(repo);
    github.commit("B", { "a.ts": "changed", "b.ts": "2", "c.ts": "3" });
    github.commit("C", { "a.ts": "changed", "c.ts": "3" });
    await syncer.sync(repo);
    await expectConverged();
    expect((await tree()).sort()).toEqual(["a.ts", "c.ts"]);
  });

  it("converges after a force-push", async () => {
    github.commit("A", { "a.ts": "1", "b.ts": "2" });
    await syncer.sync(repo);
    github.forcePush("Z", { "z.ts": "9" });
    await syncer.sync(repo);
    await expectConverged();
  });

  it("converges when the default branch changes at the same sha", async () => {
    github.commit("A", { "a.ts": "1" });
    await syncer.sync(repo);
    github.defaultBranch = "trunk";
    await expect(syncer.sync(repo)).resolves.toBe("synced");
    expect((await row()).default_branch).toBe("trunk");
  });

  it("catches up with a push that lands during the run", async () => {
    github.commit("A", { "a.ts": "1" });
    github.api.getRepositoryTree.mockImplementationOnce(async (_ref, sha) => {
      const result = Object.entries(github.commits.get(sha)!.files).map(([path, c]) => ({ path, blobSha: `blob:${c}`, size: 1 }));
      github.commit("B", { "a.ts": "1", "b.ts": "2" });
      return result;
    });
    await syncer.sync(repo);
    await expectConverged();
  });

  it("uses the tarball for a large first sync and blobs for small deltas", async () => {
    const files = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`src/f${i}.ts`, `export function f${i}() {}`]));
    github.commit("A", files);
    await syncer.sync(repo);
    expect(github.api.getArchiveFiles).toHaveBeenCalledTimes(1);
    expect(github.api.getFileContent).not.toHaveBeenCalled();

    github.commit("B", { ...files, "src/f0.ts": "export function changed() {}" });
    await syncer.sync(repo);
    expect(github.api.getArchiveFiles).toHaveBeenCalledTimes(1);
    expect(github.api.getFileContent).toHaveBeenCalledTimes(1);
  });

  it("doesn't advance the cursor when a file fetch fails, and recovers on retry", async () => {
    github.commit("A", { "a.ts": "1" });
    github.api.getFileContent.mockRejectedValueOnce(new Error("rate limited"));
    await expect(syncer.sync(repo)).rejects.toThrow("rate limited");
    expect((await row()).head_sha).toBeNull();
    expect(await tree()).toEqual([]);

    await syncer.sync(repo);
    await expectConverged();
  });

  it("links an edited file to a file the same sync didn't touch", async () => {
    github.commit("A", { "src/util.ts": "export function helper() {}", "src/app.ts": "export function run() {}" });
    await syncer.sync(repo);
    github.commit("B", {
      "src/util.ts": "export function helper() {}",
      "src/app.ts": `import { helper } from "./util";\nexport function run() {\n  helper();\n}`
    });
    await syncer.sync(repo);

    const edges = await db.pool.query(
      `SELECT f.path AS from_path, t.path AS to_path, de.edge_type
         FROM dependency_edges de JOIN tree_nodes f ON f.id = de.from_node_id JOIN tree_nodes t ON t.id = de.to_node_id
        ORDER BY de.edge_type`
    );
    expect(edges.rows).toEqual([
      { from_path: "src/app.ts", to_path: "src/util.ts", edge_type: "imports" },
      { from_path: "src/app.ts", to_path: "src/util.ts", edge_type: "uses" }
    ]);
  });

  it("skips parsing oversized files but still tracks them", async () => {
    github.commit("A", { "big.ts": "x" });
    github.api.getRepositoryTree.mockResolvedValueOnce([{ path: "big.ts", blobSha: "blob:x", size: 5 * 1024 * 1024 }]);
    await syncer.sync(repo);
    expect(github.api.getFileContent).not.toHaveBeenCalled();
    expect(await tree()).toEqual(["big.ts"]);
  });

  describe("ownership history", () => {
    const owners = async () => {
      const rows = await db.pool.query(
        `SELECT tn.path, tn.node_type, tn.node_hash, tn.metrics, ct.author_name, ct.author_email
           FROM commit_trees ct JOIN tree_nodes tn ON tn.commit_tree_id = ct.id
          WHERE ct.repository_id = $1 AND ct.kind = 'commit' AND tn.node_type = 'file'
          ORDER BY ct.authored_at ASC, ct.id ASC`,
        [repo]
      );
      const current = new Set((await store.loadCurrentTree(repo)).map((f) => f.path));
      return foldOwnership(rows.rows, current);
    };
    const NOW = new Date("2026-06-01T00:00:00Z");

    it("attributes files to their real authors, not the syncer", async () => {
      github.commit("A", { "a.ts": "l1\nl2\nl3" }, { author: "Ada", date: "2026-03-01T00:00:00Z" });
      github.commit("B", { "a.ts": "l1\nl2\nl3", "b.ts": "x" }, { author: "Grace", date: "2026-03-02T00:00:00Z" });
      await syncer.sync(repo);
      await expect(syncer.walkHistory(repo, NOW)).resolves.toBe("complete");

      const entries = await owners();
      expect(entries.map((e) => [e.path, e.owners[0].authorName])).toEqual([["a.ts", "Ada"], ["b.ts", "Grace"]]);
    });

    it("marks the repo live once complete, and won't walk twice", async () => {
      github.commit("A", { "a.ts": "1" }, { date: "2026-03-01T00:00:00Z" });
      await syncer.sync(repo);
      await syncer.walkHistory(repo, NOW);
      expect((await row()).state).toBe("live_webhook");
      github.api.listCommits.mockClear();
      await expect(syncer.walkHistory(repo, NOW)).resolves.toBe("already-complete");
      expect(github.api.listCommits).not.toHaveBeenCalled();
      expect(await syncer.needsHistory(repo)).toBe(false);
    });

    it("waits for the first sync", async () => {
      await expect(syncer.walkHistory(repo, NOW)).resolves.toBe("not-ready");
    });

    it("ignores commits outside the window", async () => {
      github.commit("OLD", { "a.ts": "1" }, { date: "2020-01-01T00:00:00Z" });
      github.commit("NEW", { "a.ts": "1", "b.ts": "2" }, { date: "2026-03-01T00:00:00Z" });
      await syncer.sync(repo);
      await syncer.walkHistory(repo, NOW);
      expect(await store.findRecordedCommits(repo, ["OLD", "NEW"])).toEqual(new Set(["NEW"]));
    });

    it("resumes after a rate limit without refetching recorded commits", async () => {
      github.commit("A", { "a.ts": "1" }, { date: "2026-03-01T00:00:00Z" });
      github.commit("B", { "a.ts": "1", "b.ts": "2" }, { date: "2026-03-02T00:00:00Z" });
      await syncer.sync(repo);
      const real = github.api.getCommit.getMockImplementation()!;
      github.api.getCommit.mockImplementationOnce(real).mockRejectedValueOnce(new Error("rate limited"));
      await expect(syncer.walkHistory(repo, NOW)).rejects.toThrow("rate limited");
      expect((await db.pool.query(`SELECT history_completed_at FROM repositories`)).rows[0].history_completed_at).toBeNull();

      github.api.getCommit.mockClear();
      await syncer.walkHistory(repo, NOW);
      expect(github.api.getCommit).toHaveBeenCalledTimes(1);
    });

    it("skips merge commits so the merger isn't credited with the branch", async () => {
      github.commit("A", { "a.ts": "1" }, { date: "2026-03-01T00:00:00Z" });
      await syncer.sync(repo);
      github.api.listCommits.mockResolvedValueOnce([{ sha: "M", authorName: "Merger", authorEmail: "m@x.io", authoredAt: null, isMerge: true }]);
      await syncer.walkHistory(repo, NOW);
      expect(github.api.getCommit).not.toHaveBeenCalled();
    });

    it("attributes commits in a missed gap to their real authors", async () => {
      github.commit("A", { "a.ts": "1" }, { author: "Ada" });
      await syncer.sync(repo);
      github.commit("B", { "a.ts": "1", "b.ts": "2" }, { author: "Grace" });
      github.commit("C", { "a.ts": "1", "b.ts": "2", "c.ts": "3" }, { author: "Linus" });
      await syncer.sync(repo);

      expect(await store.findRecordedCommits(repo, ["A", "B", "C"])).toEqual(new Set(["B", "C"]));
      expect((await owners()).map((e) => [e.path, e.owners[0].authorName])).toEqual([["b.ts", "Grace"], ["c.ts", "Linus"]]);
    });

    it("still converges a force-push, without inventing attribution", async () => {
      github.commit("A", { "a.ts": "1" });
      await syncer.sync(repo);
      github.forcePush("Z", { "z.ts": "9" });
      await syncer.sync(repo);
      await expectConverged();
      expect(github.api.getCommit).not.toHaveBeenCalled();
    });

    it("isn't fooled by history order: the tree stays right when an out-of-order walk lands after a sync", async () => {
      github.commit("A", { "a.ts": "1", "deleted-later.ts": "x" }, { date: "2026-03-01T00:00:00Z" });
      github.commit("B", { "a.ts": "1" }, { date: "2026-03-02T00:00:00Z" });
      await syncer.sync(repo);
      await syncer.walkHistory(repo, NOW);
      await expectConverged();
      expect((await owners()).map((e) => e.path)).toEqual(["a.ts"]);
    });
  });

  describe("force-push attribution", () => {
    const NOW = new Date("2026-06-01T00:00:00Z");
    const when = { date: "2026-03-01T00:00:00Z" };

    it("reopens history on a force-push, credits the rewritten commit and drops the replaced one", async () => {
      github.commit("A", { "a.ts": "1" }, { ...when, author: "Ada" });
      await syncer.sync(repo);
      await syncer.walkHistory(repo, NOW);
      expect((await row()).state).toBe("live_webhook");

      github.forcePush("Z", { "a.ts": "rewritten" });
      await syncer.sync(repo);
      expect((await row()).state).toBe("indexed");
      expect(await syncer.needsHistory(repo)).toBe(true);

      await syncer.walkHistory(repo, NOW);
      expect(await store.findRecordedCommits(repo, ["A", "Z"])).toEqual(new Set(["Z"]));
      expect((await row()).state).toBe("live_webhook");
    });

    it("keeps commits older than the window when pruning", async () => {
      github.commit("OLD", { "a.ts": "1" }, { date: "2020-01-01T00:00:00Z" });
      await syncer.sync(repo);
      await store.insertCommitDiff({ repositoryId: repo, commitSha: "OLD", authoredAt: "2020-01-01T00:00:00Z", authorName: "Ada", authorEmail: null, buildNodes: () => [] });
      await syncer.walkHistory(repo, NOW);
      expect(await store.findRecordedCommits(repo, ["OLD"])).toEqual(new Set(["OLD"]));
    });

    it("doesn't prune when the listing hit the cap", async () => {
      github.commit("A", { "a.ts": "1" }, when);
      await syncer.sync(repo);
      await store.insertCommitDiff({ repositoryId: repo, commitSha: "UNREACHED", authoredAt: "2026-02-01T00:00:00Z", authorName: "Ada", authorEmail: null, buildNodes: () => [] });
      const capped = Array.from({ length: MAX_HISTORY_COMMITS }, (_, i) => ({ sha: `c${i}`, authorName: null, authorEmail: null, authoredAt: null, isMerge: true }));
      github.api.listCommits.mockResolvedValueOnce(capped);
      await syncer.walkHistory(repo, NOW);
      expect(await store.findRecordedCommits(repo, ["UNREACHED"])).toEqual(new Set(["UNREACHED"]));
    });

    it("doesn't reopen history for a repo that hasn't finished it", async () => {
      github.commit("A", { "a.ts": "1" });
      await syncer.sync(repo);
      github.forcePush("Z", { "a.ts": "2" });
      await syncer.sync(repo);
      expect((await row()).state).toBe("indexed");
      expect(await syncer.needsHistory(repo)).toBe(true);
    });
  });

  describe("edges to newly added files", () => {
    const edges = async () =>
      (
        await db.pool.query(
          `SELECT f.path AS src, t.path AS dst, de.edge_type AS type
             FROM dependency_edges de JOIN tree_nodes f ON f.id = de.from_node_id JOIN tree_nodes t ON t.id = de.to_node_id
            ORDER BY type`
        )
      ).rows;
    const app = `import { helper } from "./util";\nexport function run() {\n  helper();\n}`;
    const util = "export function helper() {}";

    it("links an unchanged importer when its target appears", async () => {
      github.commit("A", { "src/app.ts": app });
      await syncer.sync(repo);
      expect(await edges()).toEqual([]);

      github.commit("B", { "src/app.ts": app, "src/util.ts": util });
      await syncer.sync(repo);

      expect(await edges()).toEqual([
        { src: "src/app.ts", dst: "src/util.ts", type: "imports" },
        { src: "src/app.ts", dst: "src/util.ts", type: "uses" }
      ]);
    });

    it("keeps the importer out of the delta, so it gets no new rows", async () => {
      github.commit("A", { "src/app.ts": app });
      await syncer.sync(repo);
      github.commit("B", { "src/app.ts": app, "src/util.ts": util });
      await syncer.sync(repo);
      const rows = await db.pool.query(`SELECT count(*)::int AS n FROM tree_nodes tn JOIN commit_trees ct ON ct.id = tn.commit_tree_id WHERE ct.kind = 'sync' AND tn.path = 'src/app.ts' AND tn.node_type = 'file'`);
      expect(rows.rows[0].n).toBe(1);
    });

    it("links an importer when its target arrives by rename", async () => {
      github.commit("A", { "src/app.ts": app, "src/old.ts": util });
      await syncer.sync(repo);
      github.commit("B", { "src/app.ts": app, "src/util.ts": util });
      await syncer.sync(repo);
      expect((await edges()).map((e) => e.dst)).toContain("src/util.ts");
    });

    it("fetches only the importers, not the whole repo", async () => {
      github.commit("A", { "src/app.ts": app, "src/other.ts": "export const x = 1;" });
      await syncer.sync(repo);
      github.api.getFileContent.mockClear();
      github.commit("B", { "src/app.ts": app, "src/other.ts": "export const x = 1;", "src/util.ts": util });
      await syncer.sync(repo);
      expect(github.api.getFileContent).toHaveBeenCalledTimes(2);
    });

    it("forgets candidates a file no longer has", async () => {
      github.commit("A", { "src/app.ts": app });
      await syncer.sync(repo);
      github.commit("B", { "src/app.ts": "export function run() {}" });
      await syncer.sync(repo);
      github.api.getFileContent.mockClear();
      github.commit("C", { "src/app.ts": "export function run() {}", "src/util.ts": util });
      await syncer.sync(repo);
      expect(github.api.getFileContent).toHaveBeenCalledTimes(1);
      expect(await edges()).toEqual([]);
    });
  });

  describe("recordFailure", () => {
    it("surfaces the error, truncated, and a later sync clears it", async () => {
      github.commit("A", { "a.ts": "1" });
      await syncer.sync(repo);
      await syncer.recordFailure(repo, "x".repeat(2000));
      const failed = (await db.pool.query(`SELECT state, sync_error FROM repositories WHERE id = $1`, [repo])).rows[0];
      expect(failed.state).toBe("error");
      expect(failed.sync_error).toHaveLength(1000);

      await syncer.sync(repo);
      expect((await db.pool.query(`SELECT sync_error FROM repositories WHERE id = $1`, [repo])).rows[0].sync_error).toBeNull();
    });

    it("leaves a disabled repo disabled", async () => {
      await db.pool.query(`UPDATE repositories SET state = 'disabled' WHERE id = $1`, [repo]);
      await syncer.recordFailure(repo, "boom");
      expect((await row()).state).toBe("disabled");
    });
  });
});
