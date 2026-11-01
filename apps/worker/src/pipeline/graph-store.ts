import { randomUUID } from "node:crypto";
import { foldFileTree, type FoldedFileEntry } from "@pacer/shared";
import type { Pool, PoolClient } from "pg";

export type CommitTreeKind = "commit" | "pr";

export interface CommitTreeInput {
  repositoryId: string;
  /** Defaults to 'commit'. 'sync' rows are only ever written by applySyncDelta. */
  kind?: CommitTreeKind;
  commitSha: string;
  parentSha: string | null;
  authoredAt?: string;
  authorName?: string | null;
  authorEmail?: string | null;
}

export type TreeNodeType = "file" | "symbol" | "dependency";

export interface TreeNodeInput {
  commitTreeId: string;
  nodeType: TreeNodeType;
  path?: string;
  symbolName?: string;
  nodeHash: string;
  embeddingId?: string;
  metrics?: Record<string, unknown>;
}

export interface DependencyEdgeInput {
  fromNodeId: string;
  toNodeId: string;
  edgeType: string;
  /** Human-readable specifics, e.g. the imported name for a 'uses' edge. */
  label?: string;
}

export type DiscussionSource = "pr_comment" | "issue_comment" | "review_comment";

export interface DiscussionInput {
  treeNodeId: string;
  source: DiscussionSource;
  externalId: string;
  hunkStartLine?: number | null;
  hunkEndLine?: number | null;
  authorName?: string | null;
  authorEmail?: string | null;
  embeddingId?: string | null;
}

export interface CurrentNode {
  id: string;
  path: string;
  nodeType: TreeNodeType;
  symbolName: string | null;
}

export interface SyncDeltaInput {
  repositoryId: string;
  /** The cursor this delta was computed from. The write aborts if it moved. */
  expectedHeadSha: string | null;
  headSha: string;
  defaultBranch: string;
  /** History was rewritten: reopen the ownership walk in this same write. */
  resetHistory?: boolean;
  /** Empty when the tree already matches; the cursor still advances. */
  buildNodes: (commitTreeId: string) => TreeNodeInput[];
  /** Runs after the nodes are inserted, against the post-write current graph. */
  buildEdges: (currentNodes: CurrentNode[]) => DependencyEdgeInput[];
}

export interface CommitDiffInput {
  repositoryId: string;
  commitSha: string;
  authoredAt: string | null;
  authorName: string | null;
  authorEmail: string | null;
  buildNodes: (commitTreeId: string) => TreeNodeInput[];
}

const INSERT_NODES_SQL = `INSERT INTO tree_nodes (commit_tree_id, node_type, path, symbol_name, node_hash, embedding_id, metrics)
  SELECT * FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::jsonb[])`;

function nodeParams(inputs: TreeNodeInput[]): unknown[] {
  return [
    inputs.map((input) => input.commitTreeId),
    inputs.map((input) => input.nodeType),
    inputs.map((input) => input.path ?? null),
    inputs.map((input) => input.symbolName ?? null),
    inputs.map((input) => input.nodeHash),
    inputs.map((input) => input.embeddingId ?? null),
    inputs.map((input) => (input.metrics ? JSON.stringify(input.metrics) : null))
  ];
}

const INSERT_EDGES_SQL = `INSERT INTO dependency_edges (from_node_id, to_node_id, edge_type, label)
  SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::text[], $4::text[])
  ON CONFLICT (from_node_id, to_node_id, edge_type) DO NOTHING`;

function edgeParams(inputs: DependencyEdgeInput[]): unknown[] {
  return [
    inputs.map((i) => i.fromNodeId),
    inputs.map((i) => i.toNodeId),
    inputs.map((i) => i.edgeType),
    inputs.map((i) => i.label ?? null)
  ];
}

/**
 * Deterministic Postgres graph writer: repo -> commit -> tree -> file -> symbol -> dependency.
 * Never stores raw file contents (System Design §5, GitHub Integration §Design constraints).
 */
export class GraphStore {
  constructor(private readonly pool: Pool) {}

  async upsertCommitTree(input: CommitTreeInput): Promise<{ commitTreeId: string }> {
    const result = await this.pool.query<{ id: string }>(
      `INSERT INTO commit_trees (repository_id, commit_sha, parent_sha, authored_at, author_name, author_email, kind)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (repository_id, commit_sha, kind) WHERE kind <> 'sync' DO UPDATE
         SET parent_sha = EXCLUDED.parent_sha,
             authored_at = COALESCE(EXCLUDED.authored_at, commit_trees.authored_at),
             author_name = COALESCE(EXCLUDED.author_name, commit_trees.author_name),
             author_email = COALESCE(EXCLUDED.author_email, commit_trees.author_email)
       RETURNING id`,
      [
        input.repositoryId,
        input.commitSha,
        input.parentSha,
        input.authoredAt ?? null,
        input.authorName ?? null,
        input.authorEmail ?? null,
        input.kind ?? "commit"
      ]
    );
    return { commitTreeId: result.rows[0].id };
  }

  /** The repository's current files: the fold of its 'sync' stream. */
  async loadCurrentTree(repositoryId: string): Promise<FoldedFileEntry[]> {
    const result = await this.pool.query(
      `SELECT tn.path, tn.node_type, tn.node_hash, tn.metrics
         FROM commit_trees ct
         JOIN tree_nodes tn ON tn.commit_tree_id = ct.id
        WHERE ct.repository_id = $1 AND ct.kind = 'sync' AND tn.node_type = 'file'
        ORDER BY ct.authored_at ASC, ct.id ASC`,
      [repositoryId]
    );
    return foldFileTree(result.rows);
  }

  /**
   * One sync, all or nothing: the delta's nodes and edges land together with
   * the cursor, so a crash at any point leaves the repo at its previous
   * cursor and the next run recomputes the same delta. Locking the repository
   * row and re-checking the cursor makes a concurrent sync lose cleanly
   * (returns false) rather than interleave. Sync rows always insert a new
   * commit_trees row: they're an ordered log (see migration 001).
   */
  async applySyncDelta(input: SyncDeltaInput): Promise<boolean> {
    const client: PoolClient = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const cursor = await client.query<{ head_sha: string | null }>(`SELECT head_sha FROM repositories WHERE id = $1 FOR UPDATE`, [input.repositoryId]);
      if (cursor.rows.length === 0 || cursor.rows[0].head_sha !== input.expectedHeadSha) {
        await client.query("ROLLBACK");
        return false;
      }

      const commitTreeId = randomUUID();
      const nodes = input.buildNodes(commitTreeId);
      if (nodes.length > 0) {
        await client.query(
          `INSERT INTO commit_trees (id, repository_id, commit_sha, kind, authored_at)
           VALUES ($1, $2, $3, 'sync', clock_timestamp())`,
          [commitTreeId, input.repositoryId, input.headSha]
        );
        await client.query(INSERT_NODES_SQL, nodeParams(nodes));
        const edges = input.buildEdges(await this.loadCurrentNodes(client, input.repositoryId));
        if (edges.length > 0) await client.query(INSERT_EDGES_SQL, edgeParams(edges));
      }

      await client.query(
        `UPDATE repositories
            SET head_sha = $2, default_branch = $3, last_synced_at = now(), sync_error = NULL, updated_at = now(),
                history_completed_at = CASE WHEN $4 THEN NULL ELSE history_completed_at END
          WHERE id = $1`,
        [input.repositoryId, input.headSha, input.defaultBranch, input.resetHistory ?? false]
      );
      await client.query("COMMIT");
      return true;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  // Each path's nodes from its newest sync row. Older rows are excluded so a
  // symbol the file no longer defines can't be picked as an edge target.
  private async loadCurrentNodes(client: PoolClient, repositoryId: string): Promise<CurrentNode[]> {
    const result = await client.query<{ id: string; path: string; node_type: TreeNodeType; symbol_name: string | null }>(
      `WITH latest AS (
         SELECT DISTINCT ON (tn.path) tn.path, tn.commit_tree_id, tn.metrics->>'status' AS status
           FROM tree_nodes tn
           JOIN commit_trees ct ON ct.id = tn.commit_tree_id
          WHERE ct.repository_id = $1 AND ct.kind = 'sync' AND tn.node_type = 'file'
          ORDER BY tn.path, ct.authored_at DESC, ct.id DESC
       )
       SELECT tn.id, tn.path, tn.node_type, tn.symbol_name
         FROM tree_nodes tn
         JOIN latest ON latest.path = tn.path AND latest.commit_tree_id = tn.commit_tree_id
        WHERE latest.status IS DISTINCT FROM 'removed'`,
      [repositoryId]
    );
    return result.rows.map((row) => ({ id: row.id, path: row.path, nodeType: row.node_type, symbolName: row.symbol_name }));
  }

  /**
   * Current files that could import one of `paths`, read from the candidates
   * stored when they were last parsed. Rows written before candidates existed
   * simply don't match; they pick theirs up on their next edit.
   */
  async findImportersOf(repositoryId: string, paths: string[]): Promise<string[]> {
    if (paths.length === 0) return [];
    const result = await this.pool.query<{ path: string }>(
      `SELECT path FROM (
         SELECT DISTINCT ON (tn.path) tn.path, tn.metrics
           FROM tree_nodes tn
           JOIN commit_trees ct ON ct.id = tn.commit_tree_id
          WHERE ct.repository_id = $1 AND ct.kind = 'sync' AND tn.node_type = 'file'
          ORDER BY tn.path, ct.authored_at DESC, ct.id DESC
       ) latest
       WHERE metrics->>'status' IS DISTINCT FROM 'removed'
         AND metrics->'importCandidates' ?| $2::text[]`,
      [repositoryId, paths]
    );
    return result.rows.map((row) => row.path);
  }

  /**
   * Removes 'commit' rows inside the window that the branch no longer contains:
   * the commits a force-push replaced. Left alone they'd double-count against
   * their rewritten copies, and those are the only rows credited with that work.
   */
  async pruneUnreachableCommits(repositoryId: string, since: string, reachableShas: string[]): Promise<number> {
    const result = await this.pool.query(
      `DELETE FROM commit_trees
        WHERE repository_id = $1 AND kind = 'commit' AND authored_at >= $2
          AND commit_sha <> ALL($3::text[])`,
      [repositoryId, since, reachableShas]
    );
    return result.rowCount ?? 0;
  }

  async deleteDiscussion(source: DiscussionSource, externalId: string): Promise<void> {
    await this.pool.query(`DELETE FROM tree_node_discussions WHERE source = $1 AND external_id = $2`, [source, externalId]);
  }

  /** Which of these commits already have a 'commit' row, so walks can resume. */
  async findRecordedCommits(repositoryId: string, shas: string[]): Promise<Set<string>> {
    const result = await this.pool.query<{ commit_sha: string }>(
      `SELECT commit_sha FROM commit_trees WHERE repository_id = $1 AND kind = 'commit' AND commit_sha = ANY($2::text[])`,
      [repositoryId, shas]
    );
    return new Set(result.rows.map((row) => row.commit_sha));
  }

  /**
   * One commit's attribution rows. A commit is immutable, so an existing row
   * means the work is done and this is a no-op. A commit with no files still
   * gets a row, which keeps later walks from refetching it.
   */
  async insertCommitDiff(input: CommitDiffInput): Promise<void> {
    const client: PoolClient = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const commitTree = await client.query<{ id: string }>(
        `INSERT INTO commit_trees (repository_id, commit_sha, kind, authored_at, author_name, author_email)
         VALUES ($1, $2, 'commit', $3, $4, $5)
         ON CONFLICT (repository_id, commit_sha, kind) WHERE kind <> 'sync' DO NOTHING
         RETURNING id`,
        [input.repositoryId, input.commitSha, input.authoredAt, input.authorName, input.authorEmail]
      );
      if (commitTree.rows.length > 0) {
        const nodes = input.buildNodes(commitTree.rows[0].id);
        if (nodes.length > 0) await client.query(INSERT_NODES_SQL, nodeParams(nodes));
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Replaces the full tree_nodes set for one commit_tree_id: delete-then-
   * insert, not an ON CONFLICT upsert, because tree_nodes.node_hash carries
   * only a lookup INDEX (entities_by_hash), not a UNIQUE constraint
   * (infra/postgres/init.sql). This is still correct under a BullMQ retry
   * because a commit's node set is fully deterministic and reproducible
   * from the same inputs — the delete makes a retry converge on the same
   * final rows a first attempt would, instead of accumulating duplicates.
   * It also self-cleans nodes for files/symbols a future diff-based
   * population removes on a later re-run, which an ON CONFLICT upsert
   * alone would not.
   */
  async upsertTreeNodes(inputs: TreeNodeInput[]): Promise<void> {
    if (inputs.length === 0) {
      return;
    }

    const commitTreeIds = new Set(inputs.map((input) => input.commitTreeId));
    if (commitTreeIds.size !== 1) {
      throw new Error(
        "GraphStore.upsertTreeNodes: all inputs must share one commitTreeId (call once per commit snapshot)"
      );
    }
    const [commitTreeId] = commitTreeIds;

    const client: PoolClient = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`DELETE FROM tree_nodes WHERE commit_tree_id = $1`, [commitTreeId]);
      await client.query(INSERT_NODES_SQL, nodeParams(inputs));
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * FR-5.1 (Chapter 16 Design 1) — resolves the tree_node a discussion
   * should anchor to: the file at this exact path, in the commit_tree for
   * this exact commit. Returns null (never throws) when nothing matches —
   * the caller skips cleanly, same convention as every other "no match"
   * case in this pipeline.
   *
   * Note: upsertTreeNodes above does a delete-then-insert per commit_tree_id
   * (regenerating node ids each time), so a discussion anchored here would
   * be cascade-deleted if that same commit_tree_id's nodes were ever
   * rewritten later (e.g. a retried job re-processing the same commit).
   * Narrow edge case in practice — retries only happen after a job throws,
   * and a job that already wrote tree_nodes successfully has no reason to
   * be retried — not hardened against here.
   */
  async findTreeNodeId(repositoryId: string, commitSha: string, path: string): Promise<string | null> {
    const result = await this.pool.query<{ id: string }>(
      `SELECT tn.id
         FROM tree_nodes tn
         JOIN commit_trees ct ON ct.id = tn.commit_tree_id
        WHERE ct.repository_id = $1 AND ct.commit_sha = $2 AND tn.path = $3 AND tn.node_type = 'file'
        LIMIT 1`,
      [repositoryId, commitSha, path]
    );
    return result.rows[0]?.id ?? null;
  }

  /**
   * The file's node in the current tree, for anchoring a discussion whose own
   * commit was never recorded: a backfilled comment, or a webhook for a PR
   * whose head snapshot doesn't exist.
   */
  async findCurrentFileNodeId(repositoryId: string, path: string): Promise<string | null> {
    const result = await this.pool.query<{ id: string; status: string | null }>(
      `SELECT tn.id, tn.metrics->>'status' AS status
         FROM tree_nodes tn
         JOIN commit_trees ct ON ct.id = tn.commit_tree_id
        WHERE ct.repository_id = $1 AND ct.kind = 'sync' AND tn.path = $2 AND tn.node_type = 'file'
        ORDER BY ct.authored_at DESC, ct.id DESC
        LIMIT 1`,
      [repositoryId, path]
    );
    const row = result.rows[0];
    return row && row.status !== "removed" ? row.id : null;
  }

  /**
   * FR-5.1 — anchors one discussion comment to a tree_node. ON CONFLICT DO
   * NOTHING on (source, external_id) makes this safe under BullMQ retry /
   * webhook redelivery, same idempotency shape as upsertCommitTree's
   * ON CONFLICT (repository_id, commit_sha).
   */
  async insertDiscussion(input: DiscussionInput): Promise<void> {
    await this.pool.query(
      `INSERT INTO tree_node_discussions
         (tree_node_id, source, external_id, hunk_start_line, hunk_end_line, author_name, author_email, embedding_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (source, external_id) DO UPDATE SET embedding_id = EXCLUDED.embedding_id`,
      [
        input.treeNodeId,
        input.source,
        input.externalId,
        input.hunkStartLine ?? null,
        input.hunkEndLine ?? null,
        input.authorName ?? null,
        input.authorEmail ?? null,
        input.embeddingId ?? null
      ]
    );
  }
}
