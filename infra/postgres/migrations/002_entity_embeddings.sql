-- Moves embeddings from delivery-keyed ids (one row per webhook) to the
-- entity-keyed ids the worker now writes (computeEntityEmbeddingId), so a repo
-- that predates them gets deduplicated rather than duplicated by the backfill.

ALTER TABLE repositories ADD COLUMN discussions_reconciled_at TIMESTAMPTZ;

-- metadata can't identify a comment or review (its entityId is the parent's
-- number), but ingestion_events kept every payload, so a row is matched to its
-- event by repo, event kind and exact text.
CREATE TEMP TABLE embedding_rekey ON COMMIT DROP AS
WITH events AS (
  SELECT r.id AS repo_id, ie.received_at, v.source_type, v.entity_key, v.text
    FROM ingestion_events ie
    JOIN repositories r ON r.github_repo_id = ie.github_repository_id
   CROSS JOIN LATERAL (
     SELECT 'pr', 'pr/' || (ie.payload#>>'{pull_request,number}'),
            (ie.payload#>>'{pull_request,title}') || E'\n\n' || coalesce(ie.payload#>>'{pull_request,body}', '')
      WHERE ie.event_type = 'pull_request'
     UNION ALL
     SELECT 'issue', 'issue/' || (ie.payload#>>'{issue,number}'),
            btrim((ie.payload#>>'{issue,title}') || E'\n\n' || coalesce(ie.payload#>>'{issue,body}', ''), E' \t\r\n')
      WHERE ie.event_type = 'issues'
     UNION ALL
     SELECT 'comment', 'comment/' || (ie.payload#>>'{comment,id}'), ie.payload#>>'{comment,body}'
      WHERE ie.event_type = 'issue_comment'
     UNION ALL
     SELECT 'review', 'review/' || (ie.payload#>>'{review,id}'), ie.payload#>>'{review,body}'
      WHERE ie.event_type = 'pull_request_review'
     UNION ALL
     SELECT 'review', 'review-comment/' || (ie.payload#>>'{comment,id}'), ie.payload#>>'{comment,body}'
      WHERE ie.event_type = 'pull_request_review_comment'
   ) AS v(source_type, entity_key, text)
   WHERE v.entity_key IS NOT NULL AND v.text IS NOT NULL
)
SELECT DISTINCT ON (e.embedding_id)
       e.embedding_id AS old_id,
       encode(sha256(convert_to(e.repo_id::text || ':entity:' || ev.entity_key || ':entity:' || e.source_type, 'UTF8')), 'hex') AS new_id,
       ev.entity_key,
       ev.received_at
  FROM embeddings e
  JOIN events ev ON ev.repo_id = e.repo_id AND ev.source_type = e.source_type AND ev.text = e.text
 WHERE e.source_type IN ('pr', 'issue', 'comment', 'review')
 ORDER BY e.embedding_id, ev.received_at DESC;

DELETE FROM embedding_rekey WHERE old_id = new_id;

UPDATE tree_node_discussions d
   SET embedding_id = k.new_id
  FROM embedding_rekey k
 WHERE d.embedding_id = k.old_id;

-- Keep the newest version of each entity, and only if it doesn't exist yet.
DELETE FROM embeddings e
 USING embedding_rekey k
 WHERE e.embedding_id = k.old_id
   AND (
     EXISTS (SELECT 1 FROM embeddings kept WHERE kept.embedding_id = k.new_id)
     OR EXISTS (
       SELECT 1 FROM embedding_rekey newer
        WHERE newer.new_id = k.new_id
          AND (newer.received_at, newer.old_id) > (k.received_at, k.old_id)
     )
   );

UPDATE embeddings e
   SET embedding_id = k.new_id,
       metadata = e.metadata || jsonb_build_object('entityKey', k.entity_key)
  FROM embedding_rekey k
 WHERE e.embedding_id = k.old_id;
