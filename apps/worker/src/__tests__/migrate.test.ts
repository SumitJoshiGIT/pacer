import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { computeEntityEmbeddingId } from "../pipeline/embeddings.js";
import { runMigrations } from "../migrate.js";
import { TEST_POSTGRES_URL, createTestDatabase, seedRepository } from "./test-db.js";

vi.mock("../pipeline/pool.js", () => ({ pool: {} }));

describe.skipIf(!TEST_POSTGRES_URL)("runMigrations", () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let client: Client;

  beforeEach(async () => {
    db = await createTestDatabase();
    client = new Client({ connectionString: db.url });
    await client.connect();
  });

  afterEach(async () => {
    await client.end();
    await db.drop();
  });

  async function dirWith(files: Record<string, string>): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "migrations-"));
    for (const [name, sql] of Object.entries(files)) await writeFile(join(dir, name), sql);
    return dir;
  }

  it("applies pending files in name order, once", async () => {
    const dir = await dirWith({
      "002_b.sql": "INSERT INTO t VALUES (2);",
      "001_a.sql": "CREATE TABLE t (n INT); INSERT INTO t VALUES (1);"
    });
    expect(await runMigrations(client, dir)).toEqual(["001_a.sql", "002_b.sql"]);
    expect(await runMigrations(client, dir)).toEqual([]);
    expect((await client.query("SELECT count(*)::int AS n FROM t")).rows[0].n).toBe(2);
  });

  it("rolls a failed file back whole and leaves it pending", async () => {
    const dir = await dirWith({ "001_bad.sql": "CREATE TABLE half (n INT); SELECT 1/0;" });
    await expect(runMigrations(client, dir)).rejects.toThrow("001_bad.sql");
    expect((await client.query("SELECT to_regclass('half') AS t")).rows[0].t).toBeNull();
    expect((await client.query("SELECT count(*)::int AS n FROM schema_migrations")).rows[0].n).toBe(0);
  });

  it("is safe to run concurrently", async () => {
    const other = new Client({ connectionString: db.url });
    await other.connect();
    const dir = await dirWith({ "001_a.sql": "CREATE TABLE once (n INT);" });
    const results = await Promise.all([runMigrations(client, dir), runMigrations(other, dir)]);
    await other.end();
    expect(results.flat()).toEqual(["001_a.sql"]);
  });

  describe("the real migrations", () => {
    it("files email-less rows as 'pr' and lets kinds share a sha while sync rows repeat", async () => {
      const repo = await seedRepository(client);
      await client.query(`INSERT INTO commit_trees (repository_id, commit_sha, author_email) VALUES ($1, 'aaa', 'a@x.io'), ($1, 'bbb', NULL)`, [repo]);
      await runMigrations(client);

      const rows = await client.query(`SELECT commit_sha, kind FROM commit_trees ORDER BY commit_sha`);
      expect(rows.rows).toEqual([{ commit_sha: "aaa", kind: "commit" }, { commit_sha: "bbb", kind: "pr" }]);

      await client.query(`INSERT INTO commit_trees (repository_id, commit_sha, kind) VALUES ($1, 'aaa', 'sync'), ($1, 'aaa', 'sync')`, [repo]);
      await expect(client.query(`INSERT INTO commit_trees (repository_id, commit_sha, kind) VALUES ($1, 'aaa', 'commit')`, [repo])).rejects.toThrow(/commit_trees_repo_sha_kind_key/);
    });
  });
});

describe.skipIf(!TEST_POSTGRES_URL)("migration 002: entity embeddings", () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let client: Client;
  let repo: string;

  beforeEach(async () => {
    db = await createTestDatabase();
    client = new Client({ connectionString: db.url });
    await client.connect();
    repo = await seedRepository(client);
  });
  afterEach(async () => {
    await client.end();
    await db.drop();
  });

  const embedding = (id: string, sourceType: string, text: string) =>
    client.query(`INSERT INTO embeddings (embedding_id, repo_id, source_type, metadata, text, vector) VALUES ($1, $2, $3, '{}', $4, array_fill(0, ARRAY[1024])::vector)`, [id, repo, sourceType, text]);
  const event = (eventType: string, payload: unknown, receivedAt: string) =>
    client.query(
      `INSERT INTO ingestion_events (tenant_id, source, event_type, delivery_id, idempotency_key, github_repository_id, payload, received_at)
       VALUES ('t', 'github', $1, gen_random_uuid()::text, 'k', 1, $2, $3)`,
      [eventType, JSON.stringify(payload), receivedAt]
    );

  it("rekeys rows to the ids the worker now writes, using the stored payloads", async () => {
    await embedding("old-comment", "comment", "hello");
    await event("issue_comment", { comment: { id: 991, body: "hello" } }, "2026-01-01");
    await runMigrations(client);

    const { rows } = await client.query(`SELECT embedding_id, metadata FROM embeddings`);
    expect(rows).toEqual([{ embedding_id: computeEntityEmbeddingId(repo, "comment", "comment/991"), metadata: { entityKey: "comment/991" } }]);
  });

  it("collapses a PR's per-webhook duplicates to its newest text", async () => {
    await embedding("v1", "pr", "Title\n\nold");
    await embedding("v2", "pr", "Title\n\nnew");
    await event("pull_request", { pull_request: { number: 7, title: "Title", body: "old" } }, "2026-01-01");
    await event("pull_request", { pull_request: { number: 7, title: "Title", body: "new" } }, "2026-02-01");
    await runMigrations(client);

    const { rows } = await client.query(`SELECT embedding_id, text FROM embeddings`);
    expect(rows).toEqual([{ embedding_id: computeEntityEmbeddingId(repo, "pr", "pr/7"), text: "Title\n\nnew" }]);
  });

  it("follows the rekey in discussion anchors", async () => {
    await embedding("old-rc", "review", "nit");
    await event("pull_request_review_comment", { comment: { id: 5, body: "nit" } }, "2026-01-01");
    const tree = await client.query(`INSERT INTO commit_trees (repository_id, commit_sha, author_email) VALUES ($1, 'a', 'a@x.io') RETURNING id`, [repo]);
    const node = await client.query(`INSERT INTO tree_nodes (commit_tree_id, node_type, path, node_hash) VALUES ($1, 'file', 'a.ts', 'h') RETURNING id`, [tree.rows[0].id]);
    await client.query(`INSERT INTO tree_node_discussions (tree_node_id, source, external_id, embedding_id) VALUES ($1, 'review_comment', '5', 'old-rc')`, [node.rows[0].id]);
    await runMigrations(client);

    const { rows } = await client.query(`SELECT embedding_id FROM tree_node_discussions`);
    expect(rows[0].embedding_id).toBe(computeEntityEmbeddingId(repo, "review", "review-comment/5"));
  });

  it("leaves rows it can't match, so nothing is lost", async () => {
    await embedding("no-event", "comment", "orphan");
    await embedding("code-row", "code", "x");
    await runMigrations(client);
    const { rows } = await client.query(`SELECT embedding_id FROM embeddings ORDER BY 1`);
    expect(rows.map((row) => row.embedding_id)).toEqual(["code-row", "no-event"]);
  });
});
