import { randomUUID } from "node:crypto";
import { Client, Pool } from "pg";

/**
 * Real-Postgres tests run only when TEST_POSTGRES_URL points at a database
 * loaded with init.sql (see Chapter 13). Each test gets a throwaway copy, so
 * they stay isolated and need no cleanup between cases.
 */
export const TEST_POSTGRES_URL = process.env.TEST_POSTGRES_URL;

function withDatabase(url: string, name: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${name}`;
  return parsed.toString();
}

export async function createTestDatabase(): Promise<{ url: string; pool: Pool; drop: () => Promise<void> }> {
  if (!TEST_POSTGRES_URL) throw new Error("TEST_POSTGRES_URL is not set");
  const template = new URL(TEST_POSTGRES_URL).pathname.slice(1);
  const name = `test_${randomUUID().replaceAll("-", "")}`;
  const admin = new Client({ connectionString: withDatabase(TEST_POSTGRES_URL, "postgres") });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name} TEMPLATE ${template}`);
  await admin.end();

  const url = withDatabase(TEST_POSTGRES_URL, name);
  const pool = new Pool({ connectionString: url });
  return {
    url,
    pool,
    drop: async () => {
      await pool.end();
      const cleanup = new Client({ connectionString: withDatabase(TEST_POSTGRES_URL, "postgres") });
      await cleanup.connect();
      await cleanup.query(`DROP DATABASE ${name} WITH (FORCE)`);
      await cleanup.end();
    }
  };
}

/** Inserts the org > project > repository chain a repositories row requires. */
export async function seedRepository(db: Pick<Client, "query">, githubRepoId = 1): Promise<string> {
  const org = await db.query(`INSERT INTO orgs (name, slug) VALUES ('Org', $1) RETURNING id`, [`org-${githubRepoId}`]);
  const project = await db.query(`INSERT INTO projects (org_id, name) VALUES ($1, 'Project') RETURNING id`, [org.rows[0].id]);
  const repo = await db.query(
    `INSERT INTO repositories (project_id, github_repo_id, full_name, installation_id)
     VALUES ($1, $2, 'acme/widgets', 7) RETURNING id`,
    [project.rows[0].id, githubRepoId]
  );
  return repo.rows[0].id;
}
