import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { GraphService } from './graph.service';
import { PG_POOL } from '../database/database.module';
import { SHARED_OWNERSHIP } from './shared-ownership.provider';

// foldOwnership/foldImpact themselves (the actual folding algorithm) now
// live in packages/shared and are fully covered by
// packages/shared/src/ownership/__tests__/fold-ownership.test.ts. GraphService
// gets them via the SHARED_OWNERSHIP DI token rather than importing
// @pacer/shared directly — same CJS/ESM DI-seam reasoning as
// retrieval.service.spec.ts's SHARED_LLM mock. This file tests
// GraphService's own delegation contract (fetch history, call the fold,
// wrap the result), not the folding algorithm itself.
const foldOwnership = jest.fn();
const foldDirectoryOwnership = jest.fn();
const foldProjectOwnership = jest.fn();
const foldChurn = jest.fn();
const foldImpact = jest.fn();
// A plain function, not jest.fn(): resetAllMocks would blank it between tests.
// The real fold is ESM-only and covered in packages/shared.
const foldFileTree = (rows: { path: string; node_type: string; node_hash: string; metrics: unknown }[]) =>
  rows.map((row) => ({ path: row.path, nodeType: row.node_type, nodeHash: row.node_hash, metrics: row.metrics }));

describe('GraphService', () => {
  let service: GraphService;
  const query = jest.fn();

  beforeEach(async () => {
    jest.resetAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        GraphService,
        { provide: PG_POOL, useValue: { query } },
        { provide: SHARED_OWNERSHIP, useValue: { foldFileTree, foldOwnership, foldDirectoryOwnership, foldProjectOwnership, foldChurn, foldImpact } },
      ],
    }).compile();
    service = module.get<GraphService>(GraphService);
  });

  describe('getFileTree', () => {
    it('throws NotFoundException when no repository is connected', async () => {
      query.mockResolvedValueOnce({ rows: [] }); // repositories lookup

      await expect(service.getFileTree('project-1')).rejects.toThrow(NotFoundException);
    });

    it('returns null when the repository has no commit_trees yet', async () => {
      query.mockResolvedValueOnce({ rows: [{ id: 'repo-uuid' }] }); // repositories lookup
      query.mockResolvedValueOnce({ rows: [] }); // header query

      const result = await service.getFileTree('project-1');

      expect(result).toBeNull();
    });

    it('returns the accumulated file tree, folded from every commit, headed by the latest commit', async () => {
      query.mockResolvedValueOnce({ rows: [{ id: 'repo-uuid' }] }); // repositories lookup
      query.mockResolvedValueOnce({
        rows: [
          { commit_sha: 'sha-1', author_name: 'Ada Lovelace', author_email: 'ada@example.com', authored_at: '2026-01-01T00:00:00Z' },
        ],
      }); // header query
      query.mockResolvedValueOnce({
        rows: [
          {
            path: 'src/a.ts',
            node_type: 'file',
            node_hash: 'blob-a',
            metrics: { status: 'modified', additions: 1, deletions: 0, changes: 1 },
          },
          { path: 'src/b.ts', node_type: 'file', node_hash: 'blob-b', metrics: null },
        ],
      }); // history query
      query.mockResolvedValueOnce({ rows: [] }); // discussion-count query

      const result = await service.getFileTree('project-1');

      expect(result).toEqual({
        commitSha: 'sha-1',
        authorName: 'Ada Lovelace',
        authorEmail: 'ada@example.com',
        authoredAt: '2026-01-01T00:00:00Z',
        files: [
          { path: 'src/a.ts', nodeType: 'file', nodeHash: 'blob-a', metrics: { status: 'modified', additions: 1, deletions: 0, changes: 1 }, discussionCount: 0 },
          { path: 'src/b.ts', nodeType: 'file', nodeHash: 'blob-b', metrics: null, discussionCount: 0 },
        ],
      });
      expect(query.mock.calls[1][1]).toEqual(['repo-uuid']);
      expect(query.mock.calls[2][1]).toEqual(['repo-uuid']);
      expect(query.mock.calls[3][1]).toEqual(['repo-uuid']);
    });

    it('merges discussion counts into the matching file, per path', async () => {
      query.mockResolvedValueOnce({ rows: [{ id: 'repo-uuid' }] });
      query.mockResolvedValueOnce({
        rows: [{ commit_sha: 'sha-1', author_name: 'Ada', author_email: 'ada@example.com', authored_at: '2026-01-01T00:00:00Z' }],
      });
      query.mockResolvedValueOnce({
        rows: [
          { path: 'src/a.ts', node_type: 'file', node_hash: 'blob-a', metrics: null },
          { path: 'src/b.ts', node_type: 'file', node_hash: 'blob-b', metrics: null },
        ],
      });
      query.mockResolvedValueOnce({ rows: [{ path: 'src/a.ts', count: '3' }] }); // discussion-count query

      const result = await service.getFileTree('project-1');

      expect(result?.files).toEqual([
        { path: 'src/a.ts', nodeType: 'file', nodeHash: 'blob-a', metrics: null, discussionCount: 3 },
        { path: 'src/b.ts', nodeType: 'file', nodeHash: 'blob-b', metrics: null, discussionCount: 0 },
      ]);
    });

    it('reflects the latest commit in the header even when that commit added no tree_nodes itself', async () => {
      // The exact live-data bug: a commit_tree with zero tree_nodes rows
      // (e.g. an issue/comment event, or a push whose diff produced
      // nothing) is still the most recent commit_tree, so the header must
      // reflect it — while `files` still reflects everything accumulated
      // from earlier commits, not an empty tree.
      query.mockResolvedValueOnce({ rows: [{ id: 'repo-uuid' }] });
      query.mockResolvedValueOnce({
        rows: [{ commit_sha: 'sha-empty', author_name: 'Lin', author_email: 'lin@example.com', authored_at: '2026-01-03T00:00:00Z' }],
      });
      query.mockResolvedValueOnce({
        rows: [{ path: 'src/a.ts', node_type: 'file', node_hash: 'blob-a', metrics: { status: 'added' } }],
      });
      query.mockResolvedValueOnce({ rows: [] }); // discussion-count query

      const result = await service.getFileTree('project-1');

      expect(result?.commitSha).toBe('sha-empty');
      expect(result?.files).toEqual([{ path: 'src/a.ts', nodeType: 'file', nodeHash: 'blob-a', metrics: { status: 'added' }, discussionCount: 0 }]);
    });
  });

  describe('getFileHistory', () => {
    it('throws NotFoundException when no repository is connected', async () => {
      query.mockResolvedValueOnce({ rows: [] });

      await expect(service.getFileHistory('project-1', 'src/a.ts')).rejects.toThrow(NotFoundException);
    });

    it('returns commit history for a path, ordered newest first, capped at 50', async () => {
      query.mockResolvedValueOnce({ rows: [{ id: 'repo-uuid' }] });
      query.mockResolvedValueOnce({
        rows: [
          {
            commit_sha: 'sha-2',
            author_name: 'Grace Hopper',
            author_email: 'grace@example.com',
            authored_at: '2026-02-01T00:00:00Z',
            node_hash: 'blob-2',
            metrics: { status: 'modified', additions: 5, deletions: 1, changes: 6 },
          },
        ],
      });

      const result = await service.getFileHistory('project-1', 'src/a.ts');

      expect(result).toEqual([
        {
          commitSha: 'sha-2',
          authorName: 'Grace Hopper',
          authorEmail: 'grace@example.com',
          authoredAt: '2026-02-01T00:00:00Z',
          nodeHash: 'blob-2',
          metrics: { status: 'modified', additions: 5, deletions: 1, changes: 6 },
        },
      ]);
      expect(query.mock.calls[1][1]).toEqual(['repo-uuid', 'src/a.ts', 50]);
      expect(query.mock.calls[1][0]).toContain('ORDER BY ct.authored_at DESC NULLS LAST');
    });
  });

  describe('getDiscussions', () => {
    it('throws NotFoundException when no repository is connected', async () => {
      query.mockResolvedValueOnce({ rows: [] });

      await expect(service.getDiscussions('project-1', 'src/a.ts')).rejects.toThrow(NotFoundException);
    });

    it('returns the discussion thread for a path, newest first', async () => {
      query.mockResolvedValueOnce({ rows: [{ id: 'repo-uuid' }] });
      query.mockResolvedValueOnce({
        rows: [
          {
            id: 'disc-1',
            source: 'review_comment',
            external_id: '999',
            hunk_start_line: 10,
            hunk_end_line: 12,
            author_name: 'octocat',
            author_email: null,
            created_at: '2026-01-05T00:00:00Z',
            commit_sha: 'sha-1',
          },
        ],
      });

      const result = await service.getDiscussions('project-1', 'src/a.ts');

      expect(result).toEqual([
        {
          id: 'disc-1',
          source: 'review_comment',
          externalId: '999',
          hunkStartLine: 10,
          hunkEndLine: 12,
          authorName: 'octocat',
          authorEmail: null,
          createdAt: '2026-01-05T00:00:00Z',
          commitSha: 'sha-1',
        },
      ]);
      expect(query.mock.calls[1][1]).toEqual(['repo-uuid', 'src/a.ts']);
      expect(query.mock.calls[1][0]).toContain('ORDER BY td.created_at DESC');
    });

    it('returns an empty array, not null, when a file has no discussions', async () => {
      query.mockResolvedValueOnce({ rows: [{ id: 'repo-uuid' }] });
      query.mockResolvedValueOnce({ rows: [] });

      expect(await service.getDiscussions('project-1', 'src/a.ts')).toEqual([]);
    });
  });

  describe('getOwnership', () => {
    it('throws NotFoundException when no repository is connected', async () => {
      query.mockResolvedValueOnce({ rows: [] });

      await expect(service.getOwnership('project-1')).rejects.toThrow(NotFoundException);
    });

    it('returns null when the repository has no history yet', async () => {
      query.mockResolvedValueOnce({ rows: [{ id: 'repo-uuid' }] });
      query.mockResolvedValueOnce({ rows: [] });

      const result = await service.getOwnership('project-1');

      expect(result).toBeNull();
    });

    it('calls foldOwnership with the fetched history, and wraps its result with a computed knowledgeIslandCount', async () => {
      query.mockResolvedValueOnce({ rows: [{ id: 'repo-uuid' }] });
      const historyRow = {
        path: 'src/a.ts',
        node_type: 'file',
        node_hash: 'blob-a',
        metrics: { status: 'added', additions: 100 },
        author_name: 'Ada Lovelace',
        author_email: 'ada@example.com',
      };
      query.mockResolvedValueOnce({ rows: [historyRow] });
      query.mockResolvedValueOnce({ rows: [{ ...historyRow, metrics: {} }] }); // current paths
      const folded = [
        {
          path: 'src/a.ts',
          owners: [{ authorName: 'Ada Lovelace', authorEmail: 'ada@example.com', share: 1 }],
          isKnowledgeIsland: true,
        },
      ];
      foldOwnership.mockReturnValue(folded);
      const directories = [{ path: 'src', fileCount: 1, knowledgeIslandCount: 1, busFactor: 1, owners: folded[0].owners }];
      foldDirectoryOwnership.mockReturnValue(directories);
      const project = { ...directories[0], path: '.' };
      foldProjectOwnership.mockReturnValue(project);

      const result = await service.getOwnership('project-1');

      expect(foldOwnership).toHaveBeenCalledWith([historyRow], new Set(['src/a.ts']));
      expect(foldDirectoryOwnership).toHaveBeenCalledWith(folded);
      expect(query.mock.calls[1][0]).toContain("ct.kind = 'commit'");
      expect(query.mock.calls[2][0]).toContain("ct.kind = 'sync'");
      expect(result).toEqual({
        files: [
          {
            path: 'src/a.ts',
            owners: [{ authorName: 'Ada Lovelace', authorEmail: 'ada@example.com', share: 1 }],
            isKnowledgeIsland: true,
          },
        ],
        directories,
        project,
        knowledgeIslandCount: 1,
      });
    });
  });

  describe('getImpact', () => {
    it('throws NotFoundException when no repository is connected', async () => {
      query.mockResolvedValueOnce({ rows: [] });

      await expect(service.getImpact('project-1')).rejects.toThrow(NotFoundException);
    });

    it('returns null when the repository has no history yet', async () => {
      query.mockResolvedValueOnce({ rows: [{ id: 'repo-uuid' }] });
      query.mockResolvedValueOnce({ rows: [] });

      expect(await service.getImpact('project-1')).toBeNull();
    });

    it('calls foldImpact with the fetched history and wraps its result', async () => {
      query.mockResolvedValueOnce({ rows: [{ id: 'repo-uuid' }] });
      const historyRow = {
        path: 'src/a.ts',
        node_type: 'file',
        node_hash: 'blob-a',
        metrics: { status: 'added', additions: 10, deletions: 2 },
        author_name: 'Ada Lovelace',
        author_email: 'ada@example.com',
      };
      query.mockResolvedValueOnce({ rows: [historyRow] });
      query.mockResolvedValueOnce({ rows: [] }); // nothing synced yet, so no path filter
      foldImpact.mockReturnValue([
        {
          authorName: 'Ada Lovelace',
          authorEmail: 'ada@example.com',
          pathPrefix: 'src',
          score: 12,
          components: { churnAdjustedDiffSize: 12, hotspotProximity: 0, reviewEngagement: null },
        },
      ]);

      const result = await service.getImpact('project-1');

      expect(foldImpact).toHaveBeenCalledWith([historyRow], undefined, { since: undefined });
      expect(query.mock.calls[1][0]).toContain('ct.authored_at');
      expect(result).toEqual({
        window: 'all',
        since: null,
        entries: [
          {
            authorName: 'Ada Lovelace',
            authorEmail: 'ada@example.com',
            pathPrefix: 'src',
            score: 12,
            components: { churnAdjustedDiffSize: 12, hotspotProximity: 0, reviewEngagement: null },
          },
        ],
      });
    });

    it('turns a window into a since date for the fold and echoes it back', async () => {
      query.mockResolvedValueOnce({ rows: [{ id: 'repo-uuid' }] });
      query.mockResolvedValueOnce({ rows: [{ path: 'a.ts' }] });
      query.mockResolvedValueOnce({ rows: [] });
      foldImpact.mockReturnValue([]);
      const before = Date.now();

      const result = await service.getImpact('project-1', '30d');

      const since = foldImpact.mock.calls[0][2].since as Date;
      expect(Date.now() - 30 * 86_400_000 - since.getTime()).toBeLessThan(5_000);
      expect(since.getTime()).toBeGreaterThanOrEqual(before - 30 * 86_400_000 - 5_000);
      expect(result).toEqual({ window: '30d', since: since.toISOString(), entries: [] });
    });
  });

  describe('getDebtHeatmap', () => {
    it('returns null when the repository has no history yet', async () => {
      query.mockResolvedValueOnce({ rows: [{ id: 'repo-uuid' }] });
      query.mockResolvedValueOnce({ rows: [] });

      expect(await service.getDebtHeatmap('project-1')).toBeNull();
    });

    it('joins discussion counts onto the churn fold, defaulting to 0', async () => {
      query.mockResolvedValueOnce({ rows: [{ id: 'repo-uuid' }] });
      const historyRow = { path: 'src/a.ts', node_type: 'file', node_hash: 'h', metrics: {}, author_name: null, author_email: null, authored_at: null };
      query.mockResolvedValueOnce({ rows: [historyRow] }); // history
      query.mockResolvedValueOnce({ rows: [] }); // current paths (nothing synced yet)
      query.mockResolvedValueOnce({ rows: [{ path: 'src/a.ts', count: '3' }] }); // discussion counts
      foldChurn.mockReturnValue([
        { path: 'src/a.ts', churn: 12, changes: 2, authorCount: 1, lastChangedAt: null },
        { path: 'src/b.ts', churn: 1, changes: 1, authorCount: 1, lastChangedAt: null },
      ]);

      const result = await service.getDebtHeatmap('project-1');

      expect(foldChurn).toHaveBeenCalledWith([historyRow], undefined);
      expect(query.mock.calls[3][0]).toContain('tree_node_discussions');
      expect(result).toEqual({
        files: [
          { path: 'src/a.ts', churn: 12, changes: 2, authorCount: 1, lastChangedAt: null, discussionCount: 3 },
          { path: 'src/b.ts', churn: 1, changes: 1, authorCount: 1, lastChangedAt: null, discussionCount: 0 },
        ],
      });
    });
  });

  describe('getBlastRadius', () => {
    function mockGraph(nodes: string[], edges: [string, string][]) {
      // getGraph = getFileTree (repo, header, sync rows, discussion counts) + repo + symbols + edges
      query.mockResolvedValueOnce({ rows: [{ id: 'repo-uuid' }] });
      query.mockResolvedValueOnce({ rows: [{ commit_sha: 's', author_name: null, author_email: null, authored_at: null }] });
      query.mockResolvedValueOnce({ rows: nodes.map((path) => ({ path, node_type: 'file', node_hash: 'h', metrics: {} })) });
      query.mockResolvedValueOnce({ rows: [] });
      query.mockResolvedValueOnce({ rows: [{ id: 'repo-uuid' }] });
      query.mockResolvedValueOnce({ rows: [] });
      query.mockResolvedValueOnce({
        rows: edges.map(([from, to]) => ({ from_path: from, from_symbol: null, to_path: to, to_symbol: null, edge_type: 'imports', label: null })),
      });
    }

    it('walks importers of the selected file over the current edge set', async () => {
      mockGraph(['a.ts', 'b.ts', 'c.ts'], [['b.ts', 'a.ts'], ['c.ts', 'b.ts']]);

      const result = await service.getBlastRadius('project-1', 'a.ts');

      expect(result).toEqual({
        path: 'a.ts',
        dependencies: [],
        dependents: [
          { path: 'b.ts', depth: 1, via: 'a.ts' },
          { path: 'c.ts', depth: 2, via: 'b.ts' },
        ],
        truncated: false,
      });
    });

    it('throws NotFoundException for a path that is not in the current tree', async () => {
      mockGraph(['a.ts'], []);

      await expect(service.getBlastRadius('project-1', 'missing.ts')).rejects.toThrow(NotFoundException);
    });

    it('throws NotFoundException when nothing has been ingested yet', async () => {
      query.mockResolvedValueOnce({ rows: [{ id: 'repo-uuid' }] });
      query.mockResolvedValueOnce({ rows: [] });

      await expect(service.getBlastRadius('project-1', 'a.ts')).rejects.toThrow(NotFoundException);
    });
  });

  describe('getGraph', () => {
    it('throws NotFoundException when no repository is connected', async () => {
      query.mockResolvedValueOnce({ rows: [] });

      await expect(service.getGraph('project-1')).rejects.toThrow(NotFoundException);
    });

    it('returns null when getFileTree has nothing (no commits ingested yet)', async () => {
      query.mockResolvedValueOnce({ rows: [{ id: 'repo-uuid' }] }); // repositories lookup (getFileTree)
      query.mockResolvedValueOnce({ rows: [] }); // header query — empty

      const result = await service.getGraph('project-1');

      expect(result).toBeNull();
    });

    it('returns nodes from getFileTree plus deduped edges scoped to currently-existing paths', async () => {
      query.mockResolvedValueOnce({ rows: [{ id: 'repo-uuid' }] }); // repositories lookup (getFileTree)
      query.mockResolvedValueOnce({
        rows: [{ commit_sha: 'sha-1', author_name: 'Ada', author_email: 'ada@example.com', authored_at: '2026-01-01T00:00:00Z' }],
      }); // header
      query.mockResolvedValueOnce({
        rows: [
          { path: 'src/a.ts', node_type: 'file', node_hash: 'blob-a', metrics: null },
          { path: 'src/b.ts', node_type: 'file', node_hash: 'blob-b', metrics: null },
        ],
      }); // history
      query.mockResolvedValueOnce({ rows: [] }); // discussion counts
      query.mockResolvedValueOnce({ rows: [{ id: 'repo-uuid' }] }); // repositories lookup (getGraph's own)
      query.mockResolvedValueOnce({ rows: [] }); // symbols
      query.mockResolvedValueOnce({
        rows: [
          { from_path: 'src/a.ts', from_symbol: null, to_path: 'src/b.ts', to_symbol: null, edge_type: 'imports', label: null },
          { from_path: 'src/a.ts', from_symbol: null, to_path: 'src/gone.ts', to_symbol: null, edge_type: 'imports', label: null }, // stale — src/gone.ts no longer exists
        ],
      }); // edges

      const result = await service.getGraph('project-1');

      expect(result?.nodes).toEqual([
        { path: 'src/a.ts', nodeType: 'file', nodeHash: 'blob-a', metrics: null, discussionCount: 0 },
        { path: 'src/b.ts', nodeType: 'file', nodeHash: 'blob-b', metrics: null, discussionCount: 0 },
      ]);
      expect(result?.symbols).toEqual([]);
      expect(result?.edges).toEqual([{ fromPath: 'src/a.ts', toPath: 'src/b.ts', edgeType: 'imports' }]);
      expect(query.mock.calls[6][0]).toContain('DISTINCT ON (from_tn.path, from_tn.symbol_name, to_tn.path, to_tn.symbol_name, de.edge_type)');
    });

    it('includes current symbols and their uses-edges, dropping edges for symbols no longer present', async () => {
      query.mockResolvedValueOnce({ rows: [{ id: 'repo-uuid' }] }); // repositories lookup (getFileTree)
      query.mockResolvedValueOnce({
        rows: [{ commit_sha: 'sha-1', author_name: 'Ada', author_email: 'ada@example.com', authored_at: '2026-01-01T00:00:00Z' }],
      }); // header
      query.mockResolvedValueOnce({
        rows: [
          { path: 'src/a.ts', node_type: 'file', node_hash: 'blob-a', metrics: null },
          { path: 'src/b.ts', node_type: 'file', node_hash: 'blob-b', metrics: null },
        ],
      }); // history
      query.mockResolvedValueOnce({ rows: [] }); // discussion counts
      query.mockResolvedValueOnce({ rows: [{ id: 'repo-uuid' }] }); // repositories lookup (getGraph's own)
      query.mockResolvedValueOnce({
        rows: [
          { path: 'src/a.ts', symbol_name: 'consumer', metrics: { kind: 'function', startLine: 1, endLine: 3 } },
          { path: 'src/b.ts', symbol_name: 'helper', metrics: { kind: 'function', startLine: 1, endLine: 3 } },
        ],
      }); // symbols
      query.mockResolvedValueOnce({
        rows: [
          {
            from_path: 'src/a.ts',
            from_symbol: 'consumer',
            to_path: 'src/b.ts',
            to_symbol: 'helper',
            edge_type: 'uses',
            label: 'helper',
          },
          {
            // stale: 'gone' is no longer in the symbols list above
            from_path: 'src/a.ts',
            from_symbol: 'consumer',
            to_path: 'src/b.ts',
            to_symbol: 'gone',
            edge_type: 'uses',
            label: 'gone',
          },
        ],
      }); // edges

      const result = await service.getGraph('project-1');

      expect(result?.symbols).toEqual([
        { path: 'src/a.ts', symbolName: 'consumer', kind: 'function', startLine: 1, endLine: 3 },
        { path: 'src/b.ts', symbolName: 'helper', kind: 'function', startLine: 1, endLine: 3 },
      ]);
      expect(result?.edges).toEqual([
        { fromPath: 'src/a.ts', toPath: 'src/b.ts', edgeType: 'uses', fromSymbol: 'consumer', toSymbol: 'helper', label: 'helper' },
      ]);
    });
  });
});
