import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";

// Arbitrary but fixed: every runner must contend on the same advisory lock.
const MIGRATION_LOCK_KEY = 7_242_001;

export const DEFAULT_MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "../../../infra/postgres/migrations");

/**
 * Applies infra/postgres/migrations/*.sql in filename order, each in its own
 * transaction. init.sql stays the frozen baseline because Postgres only runs
 * it on an empty volume; everything after it belongs here.
 *
 * The session-level advisory lock makes concurrent runners safe: the loser
 * waits, then finds nothing left to apply. Returns the filenames it applied.
 */
export async function runMigrations(client: Client, migrationsDir = DEFAULT_MIGRATIONS_DIR): Promise<string[]> {
  await client.query(`SELECT pg_advisory_lock($1)`, [MIGRATION_LOCK_KEY]);
  try {
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         filename TEXT PRIMARY KEY,
         applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
       )`
    );
    const applied = await client.query<{ filename: string }>(`SELECT filename FROM schema_migrations`);
    const done = new Set(applied.rows.map((row) => row.filename));

    const files = (await readdir(migrationsDir)).filter((file) => file.endsWith(".sql")).sort();
    const ran: string[] = [];
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await readFile(join(migrationsDir, file), "utf8");
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query(`INSERT INTO schema_migrations (filename) VALUES ($1)`, [file]);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${file} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      ran.push(file);
    }
    return ran;
  } finally {
    await client.query(`SELECT pg_advisory_unlock($1)`, [MIGRATION_LOCK_KEY]);
  }
}

async function main(): Promise<void> {
  const { config } = await import("dotenv");
  config();
  const client = new Client({ connectionString: process.env.POSTGRES_URL });
  await client.connect();
  try {
    const ran = await runMigrations(client);
    console.log(ran.length > 0 ? `[migrate] applied: ${ran.join(", ")}` : "[migrate] nothing to apply");
  } finally {
    await client.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error("[migrate] failed", err);
    process.exit(1);
  });
}
