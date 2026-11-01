import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Client, Pool } from 'pg';
import { GraphService } from './graph.service';

// Runs the real SQL against real Postgres when TEST_POSTGRES_URL is set; the
// mocked graph.service.spec.ts can't catch a broken query or wrong stream.
const url = process.env.TEST_POSTGRES_URL;
const describeWithDb = url ? describe : describe.skip;
const MIGRATIONS = join(__dirname, '../../../../infra/postgres/migrations');

// The real folds are ESM-only (see shared-ownership.provider.ts) and tested in
// packages/shared. These stand-ins keep just the behaviour under test here.
const gateway = {
  foldFileTree: (rows: { path: string; node_type: string; node_hash: string; metrics: { status?: string } | null }[]) => {
    const tree = new Map<string, unknown>();
    for (const row of rows) {
      if (row.metrics?.status === 'removed') tree.delete(row.path);
      else tree.set(row.path, { path: row.path, nodeType: row.node_type, nodeHash: row.node_hash, metrics: row.metrics });
    }
    return [...tree.values()];
  },
  foldOwnership: (rows: { path: string }[], current?: Set<string>) =>
    [...new Set(rows.map((row) => row.path))]
      .filter((path) => !current || current.has(path))
      .map((path) => ({ path, owners: [], isKnowledgeIsland: false })),
  foldDirectoryOwnership: () => [],
  foldProjectOwnership: () => ({ path: '.', fileCount: 0, knowledgeIslandCount: 0, busFactor: 0, owners: [] }),
  foldChurn: (rows: { path: string }[], current?: Set<string>) =>
    [...new Set(rows.map((row) => row.path))]
      .filter((path) => !current || current.has(path))
      .map((path) => ({ path, churn: 0, changes: rows.filter((r) => r.path === path).length, authorCount: 1, lastChangedAt: null })),
  foldImpact: () => [],
};

describeWithDb('GraphService against real Postgres', () => {
  const name = `test_${randomUUID().replaceAll('-', '')}`;
  const adminUrl = () => Object.assign(new URL(url!), { pathname: '/postgres' }).toString();
  let pool: Pool;
  let service: GraphService;
  let projectId: string;
  let repoId: string;

  async function admin(sql: string): Promise<void> {
    const client = new Client({ connectionString: adminUrl() });
    await client.connect();
    await client.query(sql);
    await client.end();
  }

  async function row(kind: string, sha: string, nodes: [string, string | null, string?][], date: string, author: string | null = null) {
    const tree = await pool.query(
      `INSERT INTO commit_trees (repository_id, commit_sha, kind, authored_at, author_name, author_email)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [repoId, sha, kind, date, author, author ? `${author}@x.io` : null],
    );
    const ids: Record<string, string> = {};
    for (const [path, symbol, status] of nodes) {
      const node = await pool.query(
        `INSERT INTO tree_nodes (commit_tree_id, node_type, path, symbol_name, node_hash, metrics)
         VALUES ($1, $2, $3, $4, 'h', $5) RETURNING id`,
        [tree.rows[0].id, symbol ? 'symbol' : 'file', path, symbol, JSON.stringify(symbol ? { kind: 'function' } : { status: status ?? 'added' })],
      );
      ids[symbol ? `${path}#${symbol}` : path] = node.rows[0].id;
    }
    return ids;
  }

  beforeAll(async () => {
    await admin(`CREATE DATABASE ${name} TEMPLATE ${new URL(url!).pathname.slice(1)}`);
    pool = new Pool({ connectionString: Object.assign(new URL(url!), { pathname: `/${name}` }).toString() });
    for (const file of readdirSync(MIGRATIONS).sort()) await pool.query(readFileSync(join(MIGRATIONS, file), 'utf8'));
    service = new GraphService(pool, gateway as never);

    const org = await pool.query(`INSERT INTO orgs (name, slug) VALUES ('o', 'o') RETURNING id`);
    projectId = (await pool.query(`INSERT INTO projects (org_id, name) VALUES ($1, 'p') RETURNING id`, [org.rows[0].id])).rows[0].id;
    repoId = (
      await pool.query(
        `INSERT INTO repositories (project_id, github_repo_id, full_name, installation_id) VALUES ($1, 1, 'a/b', 1) RETURNING id`,
        [projectId],
      )
    ).rows[0].id;

    const first = await row('sync', 'A', [['a.ts', null], ['a.ts', 'oldFn'], ['b.ts', null], ['b.ts', 'helper'], ['gone.ts', null]], '2026-01-01');
    await pool.query(`INSERT INTO dependency_edges (from_node_id, to_node_id, edge_type) VALUES ($1, $2, 'imports'), ($3, $2, 'imports')`, [
      first['a.ts'],
      first['b.ts'],
      first['gone.ts'],
    ]);
    const second = await row('sync', 'B', [['a.ts', null, 'modified'], ['a.ts', 'newFn'], ['gone.ts', null, 'removed']], '2026-02-01');
    await pool.query(`INSERT INTO dependency_edges (from_node_id, to_node_id, edge_type, label) VALUES ($1, $2, 'uses', 'helper')`, [
      second['a.ts#newFn'],
      first['b.ts#helper'],
    ]);
    await row('commit', 'B', [['a.ts', null], ['gone.ts', null]], '2026-01-15', 'ada');
    await row('pr', 'P', [['feature.ts', null]], '2026-03-01');
  });

  afterAll(async () => {
    await pool?.end();
    await admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  });

  it('builds the tree from sync rows only, headed by the latest real commit', async () => {
    const tree = await service.getFileTree(projectId);
    expect(tree?.files.map((file) => file.path).sort()).toEqual(['a.ts', 'b.ts']);
    expect(tree).toMatchObject({ commitSha: 'B', authorName: 'ada' });
  });

  it('shows only the symbols from each path\'s latest sync', async () => {
    const graph = await service.getGraph(projectId);
    expect(graph?.symbols.map((symbol) => `${symbol.path}#${symbol.symbolName}`).sort()).toEqual(['a.ts#newFn', 'b.ts#helper']);
  });

  it('drops edges whose source was re-parsed without them, keeps ones from the latest parse', async () => {
    const graph = await service.getGraph(projectId);
    expect(graph?.edges).toEqual([{ fromPath: 'a.ts', toPath: 'b.ts', edgeType: 'uses', fromSymbol: 'newFn', toSymbol: 'helper', label: 'helper' }]);
  });

  it('limits ownership to current files', async () => {
    const ownership = await service.getOwnership(projectId);
    expect(ownership?.files.map((file) => file.path)).toEqual(['a.ts']);
  });

  it('selects a commit date for every history row, so windows and churn can read it', async () => {
    const heatmap = await service.getDebtHeatmap(projectId);
    expect(heatmap?.files).toEqual([expect.objectContaining({ path: 'a.ts', changes: 1, discussionCount: 0 })]);
  });

  it('walks blast radius over the current edge set only', async () => {
    const radius = await service.getBlastRadius(projectId, 'b.ts');
    expect(radius.dependents).toEqual([{ path: 'a.ts', depth: 1, via: 'b.ts' }]);
    await expect(service.getBlastRadius(projectId, 'gone.ts')).rejects.toThrow('No such file');
  });

  it('reports file history from real commits only', async () => {
    const history = await service.getFileHistory(projectId, 'a.ts');
    expect(history.map((entry) => entry.commitSha)).toEqual(['B']);
  });
});
