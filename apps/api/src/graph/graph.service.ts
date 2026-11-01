import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool } from 'pg';
import { PG_POOL } from '../database/database.module';
import { SHARED_OWNERSHIP, type SharedOwnershipGateway } from './shared-ownership.provider';

export type { FoldedFileEntry } from '@pacer/shared';
import type { FoldedFileEntry, TreeNodeHistoryRow } from '@pacer/shared';

export interface FileTreeEntry extends FoldedFileEntry {
  discussionCount: number;
}

export interface DiscussionEntry {
  id: string;
  source: string;
  externalId: string;
  hunkStartLine: number | null;
  hunkEndLine: number | null;
  authorName: string | null;
  authorEmail: string | null;
  createdAt: string;
  commitSha: string;
}

export interface GraphEdge {
  fromPath: string;
  toPath: string;
  edgeType: string;
  // Only set for a symbol-level 'uses' edge — an 'imports' edge connects
  // two whole files and leaves these undefined.
  fromSymbol?: string;
  toSymbol?: string;
  label?: string;
}

export interface GraphSymbol {
  path: string;
  symbolName: string;
  kind: string | null;
  startLine: number | null;
  endLine: number | null;
}

export interface ProjectGraph {
  nodes: FileTreeEntry[];
  symbols: GraphSymbol[];
  edges: GraphEdge[];
}

export interface FileTreeResponse {
  commitSha: string;
  authorName: string | null;
  authorEmail: string | null;
  authoredAt: string | null;
  files: FileTreeEntry[];
}

export interface FileHistoryEntry {
  commitSha: string;
  authorName: string | null;
  authorEmail: string | null;
  authoredAt: string | null;
  nodeHash: string;
  metrics: Record<string, unknown> | null;
}

interface CommitTreeHeaderRow {
  commit_sha: string;
  author_name: string | null;
  author_email: string | null;
  authored_at: string | null;
}

interface FileHistoryRow {
  commit_sha: string;
  author_name: string | null;
  author_email: string | null;
  authored_at: string | null;
  node_hash: string;
  metrics: Record<string, unknown> | null;
}

interface DiscussionCountRow {
  path: string;
  count: string; // pg returns bigint counts as strings
}

interface DiscussionRow {
  id: string;
  source: string;
  external_id: string;
  hunk_start_line: number | null;
  hunk_end_line: number | null;
  author_name: string | null;
  author_email: string | null;
  created_at: string;
  commit_sha: string;
}

interface GraphEdgeRow {
  from_path: string;
  from_symbol: string | null;
  to_path: string;
  to_symbol: string | null;
  edge_type: string;
  label: string | null;
}

interface GraphSymbolRow {
  path: string;
  symbol_name: string;
  metrics: Record<string, unknown> | null;
}

// OwnershipHistoryRow/Owner/Entry (and ImpactComponents/Entry below) are
// canonically defined in packages/shared now — both foldOwnership and
// foldImpact moved there (see shared-ownership.provider.ts for why the
// functions themselves need a DI seam from this CJS app). OwnershipResponse
// stays here — it's this endpoint's own {files, knowledgeIslandCount} HTTP
// response wrapper, not something apps/worker's per-path delegation needs.
export type {
  OwnershipHistoryRow,
  OwnershipOwner,
  OwnershipEntry,
  DirectoryOwnershipEntry,
  ChurnEntry,
  ImpactComponents,
  ImpactEntry,
} from '@pacer/shared';
import type { ChurnEntry, DirectoryOwnershipEntry, ImpactEntry, OwnershipEntry, OwnershipHistoryRow } from '@pacer/shared';
import { computeBlastRadius, type BlastRadius } from './blast-radius';

export type { BlastRadius, BlastRadiusDependent } from './blast-radius';

export interface OwnershipResponse {
  files: OwnershipEntry[];
  /** Every ancestor directory of every file, with bus factor — FR-3.1 / FR-5.3 "per directory". */
  directories: DirectoryOwnershipEntry[];
  /** The repository as one module: the headline bus factor. */
  project: DirectoryOwnershipEntry;
  knowledgeIslandCount: number;
}

/** Chapter 16's `?window=`. 'all' is the default and what the fold always did before. */
export const IMPACT_WINDOWS = ['30d', '90d', '365d', 'all'] as const;
export type ImpactWindow = (typeof IMPACT_WINDOWS)[number];

export interface ImpactResponse {
  window: ImpactWindow;
  since: string | null;
  entries: ImpactEntry[];
}

export interface DebtHeatmapEntry extends ChurnEntry {
  /** Support volume: discussion threads anchored to this file, across its history. */
  discussionCount: number;
}

/** FR-3.2 — one point per current file; churn on one axis, discussions on the other. */
export interface DebtHeatmapResponse {
  files: DebtHeatmapEntry[];
}

const FILE_HISTORY_LIMIT = 50;

function windowStart(window: ImpactWindow, now = new Date()): Date | undefined {
  if (window === 'all') return undefined;
  const days = Number(window.slice(0, -1));
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

// The newest 'sync' row per path. A sync re-parses every file it touches, so
// that row's symbols and outgoing edges are the file's complete current set.
const LATEST_SYNC_FILE_CTE = `
  latest AS (
    SELECT DISTINCT ON (tn.path) tn.path, tn.commit_tree_id
      FROM tree_nodes tn
      JOIN commit_trees ct ON ct.id = tn.commit_tree_id
     WHERE ct.repository_id = $1 AND ct.kind = 'sync' AND tn.node_type = 'file'
     ORDER BY tn.path, ct.authored_at DESC, ct.id DESC
  )`;

/**
 * Read-only queries over the code graph (commit_trees/tree_nodes) for the
 * dashboard's file-tree/history views. Never writes; population is
 * apps/worker's job (GraphStore). commit_trees holds separate streams
 * (Chapter 10 §Repository sync): the current tree, symbols and edges come only
 * from kind = 'sync'; authorship and file history only from kind = 'commit'.
 * PR snapshots are in neither, so unmerged work never appears as current.
 */
@Injectable()
export class GraphService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(SHARED_OWNERSHIP) private readonly shared: SharedOwnershipGateway
  ) {}

  private async requireRepositoryId(projectId: string): Promise<string> {
    const result = await this.pool.query<{ id: string }>(`SELECT id FROM repositories WHERE project_id = $1`, [
      projectId,
    ]);
    if (result.rows.length === 0) {
      throw new NotFoundException('No repository connected to this project');
    }
    return result.rows[0].id;
  }

  async getFileTree(projectId: string): Promise<FileTreeResponse | null> {
    const repositoryId = await this.requireRepositoryId(projectId);

    const header = await this.pool.query<CommitTreeHeaderRow>(
      `SELECT commit_sha, author_name, author_email, authored_at
         FROM commit_trees
        WHERE repository_id = $1 AND kind <> 'pr'
        ORDER BY (kind = 'commit') DESC, authored_at DESC NULLS LAST, id DESC
        LIMIT 1`,
      [repositoryId],
    );

    if (header.rows.length === 0) {
      return null;
    }

    const history = await this.fetchSyncFileRows(repositoryId);

    const discussionCountByPath = await this.fetchDiscussionCounts(repositoryId);

    const [headerRow] = header.rows;
    return {
      commitSha: headerRow.commit_sha,
      authorName: headerRow.author_name,
      authorEmail: headerRow.author_email,
      authoredAt: headerRow.authored_at,
      files: this.shared.foldFileTree(history).map((file) => ({
        ...file,
        discussionCount: discussionCountByPath.get(file.path) ?? 0,
      })),
    };
  }

  // FR-5.1/FR-5.4 — discussion counts per path, so the tree surfaces which
  // files have active conversation without a separate click. Counted
  // across every historical tree_node for a path (discussions anchor to
  // a specific commit's node row, not a stable per-file id — see
  // GraphStore.findTreeNodeId), same reasoning getFileHistory already
  // uses to look across all commits for one path, not just the latest.
  private async fetchDiscussionCounts(repositoryId: string): Promise<Map<string, number>> {
    const counts = await this.pool.query<DiscussionCountRow>(
      `SELECT tn.path, count(*)::text AS count
         FROM tree_node_discussions td
         JOIN tree_nodes tn ON tn.id = td.tree_node_id
         JOIN commit_trees ct ON ct.id = tn.commit_tree_id
        WHERE ct.repository_id = $1
        GROUP BY tn.path`,
      [repositoryId],
    );
    return new Map(counts.rows.map((row) => [row.path, Number(row.count)]));
  }

  /** FR-5.1 — the discussion thread anchored to one file, across every commit that touched it. */
  async getDiscussions(projectId: string, path: string): Promise<DiscussionEntry[]> {
    const repositoryId = await this.requireRepositoryId(projectId);

    const result = await this.pool.query<DiscussionRow>(
      `SELECT td.id, td.source, td.external_id, td.hunk_start_line, td.hunk_end_line,
              td.author_name, td.author_email, td.created_at, ct.commit_sha
         FROM tree_node_discussions td
         JOIN tree_nodes tn ON tn.id = td.tree_node_id
         JOIN commit_trees ct ON ct.id = tn.commit_tree_id
        WHERE ct.repository_id = $1 AND tn.path = $2
        ORDER BY td.created_at DESC`,
      [repositoryId, path],
    );

    return result.rows.map((row) => ({
      id: row.id,
      source: row.source,
      externalId: row.external_id,
      hunkStartLine: row.hunk_start_line,
      hunkEndLine: row.hunk_end_line,
      authorName: row.author_name,
      authorEmail: row.author_email,
      createdAt: row.created_at,
      commitSha: row.commit_sha,
    }));
  }

  async getFileHistory(projectId: string, path: string): Promise<FileHistoryEntry[]> {
    const repositoryId = await this.requireRepositoryId(projectId);

    const result = await this.pool.query<FileHistoryRow>(
      `SELECT ct.commit_sha, ct.author_name, ct.author_email, ct.authored_at, tn.node_hash, tn.metrics
         FROM tree_nodes tn
         JOIN commit_trees ct ON ct.id = tn.commit_tree_id
        WHERE ct.repository_id = $1 AND ct.kind = 'commit' AND tn.path = $2 AND tn.node_type = 'file'
        ORDER BY ct.authored_at DESC NULLS LAST
        LIMIT $3`,
      [repositoryId, path, FILE_HISTORY_LIMIT],
    );

    return result.rows.map((row) => ({
      commitSha: row.commit_sha,
      authorName: row.author_name,
      authorEmail: row.author_email,
      authoredAt: row.authored_at,
      nodeHash: row.node_hash,
      metrics: row.metrics,
    }));
  }

  // node_type = 'file' because symbol rows share their file's path and would
  // otherwise fold into the same map entry.
  private async fetchSyncFileRows(repositoryId: string): Promise<TreeNodeHistoryRow[]> {
    const result = await this.pool.query<TreeNodeHistoryRow>(
      `SELECT tn.path, tn.node_type, tn.node_hash, tn.metrics
         FROM commit_trees ct
         JOIN tree_nodes tn ON tn.commit_tree_id = ct.id
        WHERE ct.repository_id = $1 AND ct.kind = 'sync' AND tn.node_type = 'file'
        ORDER BY ct.authored_at ASC, ct.id ASC`,
      [repositoryId],
    );
    return result.rows;
  }

  // Undefined until the first sync lands, so a repo that is still indexing
  // shows the attribution it has instead of nothing.
  private async fetchCurrentPaths(repositoryId: string): Promise<Set<string> | undefined> {
    const rows = await this.fetchSyncFileRows(repositoryId);
    return rows.length > 0 ? new Set(this.shared.foldFileTree(rows).map((file) => file.path)) : undefined;
  }

  // Shared by getOwnership and getImpact — both fold the same chronological
  // per-file-diff-plus-author history, just into different shapes.
  private async fetchAuthorshipHistory(repositoryId: string): Promise<OwnershipHistoryRow[]> {
    // node_type = 'file' — see the matching comment on getFileTree's own
    // history query above; symbol rows would otherwise double-count into
    // ownership/impact weight under the same path.
    const result = await this.pool.query<OwnershipHistoryRow>(
      `SELECT tn.path, tn.node_type, tn.node_hash, tn.metrics, ct.author_name, ct.author_email, ct.authored_at
         FROM commit_trees ct
         JOIN tree_nodes tn ON tn.commit_tree_id = ct.id
        WHERE ct.repository_id = $1 AND ct.kind = 'commit' AND tn.node_type = 'file'
        ORDER BY ct.authored_at ASC NULLS FIRST, ct.id ASC`,
      [repositoryId],
    );
    return result.rows;
  }

  /** FR-5.3 / FR-3.1 — knowledge distribution and bus-factor risk, Chapter 16 Design 3. */
  async getOwnership(projectId: string): Promise<OwnershipResponse | null> {
    const repositoryId = await this.requireRepositoryId(projectId);
    const history = await this.fetchAuthorshipHistory(repositoryId);

    if (history.length === 0) {
      return null;
    }

    const files = this.shared.foldOwnership(history, await this.fetchCurrentPaths(repositoryId));
    return {
      files,
      directories: this.shared.foldDirectoryOwnership(files),
      project: this.shared.foldProjectOwnership(files),
      knowledgeIslandCount: files.filter((f) => f.isKnowledgeIsland).length,
    };
  }

  /** FR-5.2 — explainable per-author, per-directory impact scores, Chapter 16 Design 2. */
  async getImpact(projectId: string, window: ImpactWindow = 'all'): Promise<ImpactResponse | null> {
    const repositoryId = await this.requireRepositoryId(projectId);
    const history = await this.fetchAuthorshipHistory(repositoryId);

    if (history.length === 0) {
      return null;
    }

    const since = windowStart(window);
    return {
      window,
      since: since?.toISOString() ?? null,
      entries: this.shared.foldImpact(history, await this.fetchCurrentPaths(repositoryId), { since }),
    };
  }

  /** FR-3.2 — churn vs support volume per current file. Null until the first commit lands, like getOwnership. */
  async getDebtHeatmap(projectId: string): Promise<DebtHeatmapResponse | null> {
    const repositoryId = await this.requireRepositoryId(projectId);
    const history = await this.fetchAuthorshipHistory(repositoryId);

    if (history.length === 0) {
      return null;
    }

    const churn = this.shared.foldChurn(history, await this.fetchCurrentPaths(repositoryId));
    const discussionCountByPath = await this.fetchDiscussionCounts(repositoryId);
    return {
      files: churn.map((entry) => ({ ...entry, discussionCount: discussionCountByPath.get(entry.path) ?? 0 })),
    };
  }

  /**
   * FR-3.3 — downstream dependents of one file, from the same current edge set
   * the canvas draws. Throws NotFound for a path that isn't in the current
   * tree: unlike "no commits yet", asking about a file that doesn't exist is
   * a caller error, not an empty state.
   */
  async getBlastRadius(projectId: string, path: string): Promise<BlastRadius> {
    const graph = await this.getGraph(projectId);
    if (!graph || !graph.nodes.some((node) => node.path === path)) {
      throw new NotFoundException('No such file in the current tree');
    }
    return computeBlastRadius(graph.edges, path);
  }

  /**
   * Problem 2 (canvas unification) — files as nodes, dependency_edges
   * ("imports" file-to-file, "uses" symbol-to-symbol — FR-5.2) as
   * connections, for a React Flow-style graph view. Symbols and outgoing edges
   * come from each path's latest sync row (LATEST_SYNC_FILE_CTE), so a removed
   * function or dropped import disappears with the next sync. An edge's target
   * can sit in an older row when only the target changed, hence the filter
   * below against the current path and symbol sets.
   */
  async getGraph(projectId: string): Promise<ProjectGraph | null> {
    const tree = await this.getFileTree(projectId);
    if (!tree) {
      return null;
    }

    const repositoryId = await this.requireRepositoryId(projectId);
    const currentPaths = new Set(tree.files.map((f) => f.path));

    const symbolRows = await this.pool.query<GraphSymbolRow>(
      `WITH ${LATEST_SYNC_FILE_CTE}
       SELECT tn.path, tn.symbol_name, tn.metrics
         FROM tree_nodes tn
         JOIN latest ON latest.path = tn.path AND latest.commit_tree_id = tn.commit_tree_id
        WHERE tn.node_type = 'symbol'
        ORDER BY tn.path, tn.symbol_name`,
      [repositoryId],
    );
    const symbols = symbolRows.rows
      .filter((row) => currentPaths.has(row.path))
      .map((row) => ({
        path: row.path,
        symbolName: row.symbol_name,
        kind: typeof row.metrics?.kind === 'string' ? row.metrics.kind : null,
        startLine: typeof row.metrics?.startLine === 'number' ? row.metrics.startLine : null,
        endLine: typeof row.metrics?.endLine === 'number' ? row.metrics.endLine : null,
      }));
    const currentSymbolKeys = new Set(symbols.map((s) => `${s.path}#${s.symbolName}`));

    const edgeRows = await this.pool.query<GraphEdgeRow>(
      `WITH ${LATEST_SYNC_FILE_CTE}
       SELECT DISTINCT ON (from_tn.path, from_tn.symbol_name, to_tn.path, to_tn.symbol_name, de.edge_type)
              from_tn.path AS from_path, from_tn.symbol_name AS from_symbol,
              to_tn.path AS to_path, to_tn.symbol_name AS to_symbol,
              de.edge_type, de.label
         FROM dependency_edges de
         JOIN tree_nodes from_tn ON from_tn.id = de.from_node_id
         JOIN tree_nodes to_tn ON to_tn.id = de.to_node_id
         JOIN latest ON latest.path = from_tn.path AND latest.commit_tree_id = from_tn.commit_tree_id
        ORDER BY from_tn.path, from_tn.symbol_name, to_tn.path, to_tn.symbol_name, de.edge_type`,
      [repositoryId],
    );

    const edges = edgeRows.rows
      .filter((row) => {
        if (row.edge_type === 'uses') {
          return (
            row.from_symbol !== null &&
            row.to_symbol !== null &&
            currentSymbolKeys.has(`${row.from_path}#${row.from_symbol}`) &&
            currentSymbolKeys.has(`${row.to_path}#${row.to_symbol}`)
          );
        }
        return currentPaths.has(row.from_path) && currentPaths.has(row.to_path);
      })
      .map((row) => ({
        fromPath: row.from_path,
        toPath: row.to_path,
        edgeType: row.edge_type,
        ...(row.from_symbol ? { fromSymbol: row.from_symbol } : {}),
        ...(row.to_symbol ? { toSymbol: row.to_symbol } : {}),
        ...(row.label ? { label: row.label } : {}),
      }));

    return { nodes: tree.files, symbols, edges };
  }
}
