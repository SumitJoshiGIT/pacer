-- Repository sync (Chapter 10 §Repository sync): a per-repo cursor, plus a
-- split of commit_trees into streams that are read for different purposes.

-- head_sha (already in init.sql, never written until now) is the sync cursor:
-- the commit whose tree the 'sync' stream currently equals. NULL means
-- "never synced", so a fresh repo needs no separate backfill code path.
ALTER TABLE repositories
  ADD COLUMN default_branch TEXT,
  ADD COLUMN last_synced_at TIMESTAMPTZ,
  ADD COLUMN history_completed_at TIMESTAMPTZ,   -- ownership walk finished
  ADD COLUMN discussions_synced_at TIMESTAMPTZ,  -- issue/PR/comment cursor
  ADD COLUMN sync_error TEXT;

-- 'sync'   current tree, symbols and edges. Read in sync order only.
-- 'commit' per-commit diffs on the default branch. Attribution only.
-- 'pr'     PR head snapshots. Anchors review comments; in neither fold.
ALTER TABLE commit_trees
  ADD COLUMN kind TEXT NOT NULL DEFAULT 'commit'
    CHECK (kind IN ('commit', 'sync', 'pr'));

-- A sync row and a commit row legitimately share a sha. Sync rows are also
-- exempt from uniqueness altogether: they're an ordered log, and a repo that
-- force-pushes A -> B -> A needs a second row for A, not a rewrite of the
-- first (which may be the baseline every later delta builds on).
ALTER TABLE commit_trees DROP CONSTRAINT commit_trees_repository_id_commit_sha_key;
CREATE UNIQUE INDEX commit_trees_repo_sha_kind_key
  ON commit_trees (repository_id, commit_sha, kind) WHERE kind <> 'sync';

-- Before this migration PR rows were only distinguishable by their missing
-- email (pull_request.user carries none). A rare email-less push is misfiled
-- as 'pr', which costs one commit's attribution and nothing else.
UPDATE commit_trees SET kind = 'pr' WHERE author_email IS NULL;

CREATE INDEX commit_trees_repo_kind_authored ON commit_trees (repository_id, kind, authored_at);
CREATE INDEX tree_nodes_commit_tree_type ON tree_nodes (commit_tree_id, node_type);
CREATE INDEX dependency_edges_to_node ON dependency_edges (to_node_id);
CREATE INDEX embeddings_repo ON embeddings (repo_id);
