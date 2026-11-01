---
title: 'Chapter 10: Worker Architecture'
description: How apps/worker actually processes GitHub ingestion jobs — BullMQ bootstrap, idempotency, the code graph writer, repository resolution, and the embedding pipeline.
slug: architecture/worker-architecture
---

:::note[Chapter 10 · Part II — Architecture]
**What you'll learn:** how the BullMQ worker actually turns a queued webhook event into rows in the code graph and vector store — idempotency, repository resolution, the graph writer, and exactly where the real implementation still stops short of the full design. **Builds on:** [Chapter 8](/architecture/github-integration/)'s webhook contract and worker-processing design, and [Chapter 9](/architecture/vector-search-and-llm/)'s embedding pipeline, which this chapter shows wired into a real job handler.
:::

`apps/worker` is the consumer side of the pipeline [Chapter 8](/architecture/github-integration/) designed: it pulls jobs off Redis/BullMQ and turns them into rows in `commit_trees`/`tree_nodes` (the code graph) and `embeddings` (the vector store). This chapter documents the pipeline **as actually built today** — not the design proposal, the real code — including what's genuinely working, what's still a documented placeholder, and the one gap that currently blocks the whole thing from running end to end against a live GitHub webhook.

## Two workers, one process

`apps/worker/src/index.ts` bootstraps two independent BullMQ `Worker` instances in a single Node process, both created from `apps/worker/src/worker.ts`/`docs-generation-worker.ts` and torn down together on `SIGINT`/`SIGTERM`:

```mermaid
flowchart LR
  subgraph Queues [Redis / BullMQ]
    ING[("ingestion-events")]
    DLQ[("ingestion-events-dlq")]
    DOCS[("docs-generation-jobs")]
  end

  ING --> IW[createIngestionWorker]
  IW -->|retries exhausted| DLQ
  DOCS --> DW[createDocsGenerationWorker]
```

Both queue names come from `packages/shared/src/queues.ts`'s `QUEUE_NAMES` — the same constants [Chapter 9](/architecture/vector-search-and-llm/#step-4--docs-generation-flow-fr-34) referenced for the docs-generation flow. Concurrency (`WORKER_CONCURRENCY`, default 5) and `REDIS_URL` come from `apps/worker/src/config.ts`; `docs-generation-jobs` consumes `processDocsGenerationJob`, which is still a pure stub (see [Gaps](#whats-still-not-built) below) — this chapter is mostly about the ingestion worker, the one with real pipeline code behind it.

## The ingestion job handler

`worker.ts`'s handler is short, but every step matters:

```mermaid
sequenceDiagram
  participant Q as ingestion-events queue
  participant W as createIngestionWorker
  participant ID as PostgresIdempotencyStore
  participant P as processGithubEvent / processSlackEvent
  participant DLQ as DeadLetterQueue

  Q->>W: deliver job (IngestionJob)
  W->>ID: hasProcessed(deliveryId)
  alt already done
    ID-->>W: true
    W-->>Q: ack, no-op
  else not yet processed
    ID-->>W: false
    W->>P: dispatch by job.source
    alt success
      P-->>W: ok
      W->>ID: markProcessed(deliveryId)
    else throws
      W-->>Q: BullMQ retries (bounded backoff)
      Note over W,DLQ: only once attemptsMade >= attempts
      W->>DLQ: push(job.data, error)
    end
  end
```

`source: "github"` dispatches to `processGithubEvent`; `"slack"`/`"discord"` both dispatch to `processSlackEvent` (there's no separate Discord parser — matches [Chapter 8](/architecture/github-integration/)'s "Out of scope here: FR2" framing, so this path is a documented stub, see below). Anything else throws, which is the correct behavior for an unrecognized job shape — it should retry and eventually dead-letter, not silently disappear.

## Idempotency: two ends of one contract

`PostgresIdempotencyStore` reads and updates `ingestion_idempotency` — it never inserts:

```ts
async hasProcessed(deliveryId: string): Promise<boolean> {
  const result = await this.pool.query<{ status: string }>(
    `SELECT status FROM ingestion_idempotency WHERE delivery_id = $1`,
    [deliveryId]
  );
  return result.rows[0]?.status === "done";
}

async markProcessed(deliveryId: string): Promise<void> {
  await this.pool.query(
    `UPDATE ingestion_idempotency SET status = 'done', completed_at = now() WHERE delivery_id = $1`,
    [deliveryId]
  );
}
```

The row itself is created elsewhere — `apps/api`'s webhook handler (`GithubService`) already does a real, working `INSERT ... ON CONFLICT ... WHERE status <> 'done' RETURNING` claim against this exact table before this worker ever sees a job. That's the split [Chapter 8](/architecture/github-integration/#reliability-security-and-backpressure) describes: `webhook/` issues the claim, the worker performs the duplicate check and transitions it to done. A missing row is treated as "never claimed" (`false`), not an error — useful in practice, since it means this pipeline is fully testable by constructing an `IngestionJob` by hand, independent of whichever end normally creates the claim.

## Repository resolution

Every graph and embedding row needs a `repositories.id` UUID, but `IngestionJob` only carries GitHub's own numeric `repositoryId`. `RepositoryResolver` bridges the two with a plain, read-only lookup:

```ts
async resolveRepositoryId(githubRepoId: number | null): Promise<string | null> {
  if (githubRepoId === null) {
    return null;
  }
  const result = await this.pool.query<{ id: string }>(
    `SELECT id FROM repositories WHERE github_repo_id = $1`,
    [githubRepoId]
  );
  return result.rows[0]?.id ?? null;
}
```

Deliberately read-only: creating a `repositories` row requires a `project_id`, which only exists once someone has connected that repo through the product's own "Configure Repositories" flow in `apps/api` — the worker has no project context to invent one from. `processGithubEvent` calls this once per dispatch and treats `null` — either because `githubRepoId` itself was `null`, or because no row matched yet — as a clean skip: log a warning, return, no retry. That distinction matters: a not-yet-connected repo is an expected, common state, not a transient failure worth burning retry attempts on.

`installation`/`installation_repositories` events skip resolution entirely — they're allowlist-sync events `apps/api`'s `GithubService.syncInstallationRepos` already owns, carry no embeddable text, and can be installation-scoped with no single repo at all.

## The code graph writer — `GraphStore`

`upsertCommitTree` is a straightforward upsert, keyed on the schema's own `UNIQUE (repository_id, commit_sha)`:

```sql
INSERT INTO commit_trees (repository_id, commit_sha, parent_sha, authored_at)
VALUES ($1, $2, $3, $4)
ON CONFLICT (repository_id, commit_sha) DO UPDATE
  SET parent_sha = EXCLUDED.parent_sha,
      authored_at = COALESCE(EXCLUDED.authored_at, commit_trees.authored_at)
RETURNING id
```

`upsertTreeNodes` is less obvious, because `tree_nodes.node_hash` carries only a lookup index (`entities_by_hash`), not a `UNIQUE` constraint — there's no natural `ON CONFLICT` target. Instead it replaces the whole node set for one `commit_tree_id` inside a transaction: `BEGIN; DELETE FROM tree_nodes WHERE commit_tree_id = $1; INSERT ...; COMMIT`. This is deliberate, not a shortcut — a commit's node set is fully deterministic from the same inputs, so delete-then-insert converges a BullMQ retry to the same final rows a first attempt would, and (unlike an upsert) it self-cleans nodes that disappear on a later re-run once real diff-based population exists. One caveat worth knowing before extending this: `dependency_edges` are `ON DELETE CASCADE` off `tree_nodes(id)`, so this delete would silently remove any edges pointing at replaced nodes — harmless today since `upsertDependencyEdges` is still a stub, but a future edge-population pass needs to re-insert edges inside this same transaction, not assume they survive it.

## Turning discussion text into embeddings

[Chapter 9](/architecture/vector-search-and-llm/#step-1--embedding-provider) already covers `EmbeddingPipeline` itself (Voyage call, deterministic `embedding_id`, the pgvector upsert) — what changed in this pass is what actually reaches it. `processIssueLikeEvent` previously built an `EmbeddingInput` with no `text` field at all, so `issues`/`issue_comment`/`pull_request_review`/`pull_request_review_comment` events produced zero embeddings, silently (`EmbeddingPipeline.upsert` skips-and-warns on missing text rather than failing the batch). GitHub already sends the relevant text inline in the webhook payload — no API call needed — so the fix is pure extraction:

| Event type | Text source |
| --- | --- |
| `issues` | `payload.issue.title` + `payload.issue.body` |
| `issue_comment`, `pull_request_review_comment` | `payload.comment.body` |
| `pull_request_review` | `payload.review.body` |

## Repository sync {#repository-sync}

Webhooks say that something changed. They don't guarantee you heard about all of it: deliveries get lost, the worker can be down, and an event for a repo that isn't connected yet is dropped. So webhooks aren't the source of truth for the code graph. GitHub's current state is, and `repositories.head_sha` records how far we've reached.

`RepositorySyncer.sync` (`processors/repository-sync.ts`) has one job: make the stored graph equal the default branch's head. It reads the head, lists the full tree there, diffs it by blob sha against the stored tree (`pipeline/tree-diff.ts`), parses what changed, and writes the delta plus the new cursor in one transaction (`GraphStore.applySyncDelta`). Every situation reduces to that comparison:

| Situation | Result |
| --- | --- |
| New repo (`head_sha` is `NULL`) | Stored tree is empty, so everything is `added` |
| Missed webhooks or worker downtime | The delta covers the whole gap |
| Force-push, or a diff too large for the Compare API | Same comparison; no commit list needed |
| Crash or failure partway | The cursor didn't move, so the next run recomputes the same delta |
| Two syncs racing | The row lock and cursor check make one lose cleanly |

Because the outcome depends only on current state, events can't arrive "out of order" and nothing needs replaying.

### Triggers

All of these enqueue the same idempotent job onto `repository-sync`, with one job id per repo so a burst collapses into one run:

- **Connect:** `GithubService.addRepository`.
- **Push to the default branch:** `processPushEvent`. The event is only a hint; pushes to other branches are ignored.
- **Sweep:** every 15 minutes and at worker startup, for every repo not `disabled`. This is what makes a lost webhook cost latency rather than data, and how a repo in `error` recovers.
- **Manual:** `POST /projects/:id/repository/sync`, the Resync button.

### The three `commit_trees` streams

`commit_trees.kind` separates rows that look alike but are read for different purposes (migration `001`):

| `kind` | Written by | Read for |
| --- | --- | --- |
| `sync` | `applySyncDelta` | Current tree, symbols, edges. Folded in sync order |
| `commit` | History walk, gap walk | Authorship and file history only |
| `pr` | `pull_request` events | Anchoring review comments. In neither fold |

The split is what makes ordering safe. Commit dates can't be trusted (rebases rewrite them, and a backfill arrives after newer data), so nothing that determines what exists is ever derived from them. Ownership folds the `commit` stream and is then filtered to paths in the current tree. A current file with no recorded commits has no owner entry, which is honest: its author is unknown, not "whoever ran the sync".

`sync` rows are exempt from the unique index because they're an ordered log: a repo force-pushed A → B → A needs a second row for A, and rewriting the first could destroy its baseline.

### Ownership history

After the first sync, `walkHistory` runs as its own job: up to 2,000 commits within the last 365 days, at one API request per commit. The tree is usable long before it finishes, and it's resumable because recorded commits are skipped and each is written in its own transaction. Later syncs record the commits in their gap the same way, up to 500. Merge commits are skipped so the merger isn't credited with the branch's work. 

A force-push has no linear gap to walk, so the sync that sees one clears `history_completed_at` in the same transaction, and the walk runs again from the new head. The walk also deletes `commit` rows inside its window that the branch no longer contains, so replaced commits aren't counted alongside their rewritten copies. It skips that pruning if the listing hit the cap, because an unlisted commit might just not have been reached. The repo shows `indexed` until the walk finishes. A force-push of a repo whose first walk hasn't finished changes nothing: the walk simply prunes when it completes.

### Discussions

`DiscussionSyncer` catches issues, PRs, comments and reviews up from `discussions_synced_at`. Its first run is a backfill over the same 365-day window. Embedding ids are keyed on the entity (`pr/12`, `comment/991`), so a webhook and a backfill of one item converge on one row, and an edit updates it.

If embeddings aren't configured the cursor stays put, so nothing is marked seen without being embedded.

GitHub has no listing of deletions, so `reconcileDeletions` runs weekly per repo (`discussions_reconciled_at`). It compares stored entity keys, held in `metadata.entityKey`, with complete listings of issues, PRs, comments and review comments, and removes what's gone, including a review comment's anchor. Three details keep it safe:

- Stored keys are read before listing, so an item created during the listing can't look deleted.
- A listing that reaches the 50,000-item cap is skipped for that run, because an absent item there proves nothing.
- Reviews are excluded: they have no repo-wide listing, and GitHub doesn't allow deleting a submitted one.

So a deleted item can stay searchable for up to a week if its webhook was lost.

Migration `002` moved older delivery-keyed rows to entity ids. A row is matched to its webhook payload in `ingestion_events` by repo, event kind and exact text, and when an item has several versions the newest is kept. Rows with no matching event are left as they were, without an `entityKey`, so the weekly check ignores them.

### Cost and limits

- Content comes from a tarball, one request for any number of files, when a delta has more than 30 parseable files, and from the Blobs API otherwise. Files over 1 MB are tracked but not parsed.
- Rate limits delay the job until GitHub's reset time without spending a retry. Other failures retry five times, then set `state = 'error'` and `sync_error`, shown on the project page.
- `repository-sync` jobs run at `SYNC_CONCURRENCY` (default 2), because they share one rate limit per installation.
- Each parsed file stores its `importCandidates`, every path its relative imports could mean. When a sync adds or renames a file, `findImportersOf` finds unchanged files that were waiting for it, and those are parsed for edges only. They stay out of the delta, so their nodes remain current. Files last parsed before candidates existed join in at their next edit.

### Repository states

`connected` → `indexing` (first sync running) → `indexed` (tree ready, history still loading) → `live_webhook` (history complete). `error` holds a failed job's message until a later run succeeds, and a force-push returns a `live_webhook` repo to `indexed` while history is rebuilt. Empty repos settle at `indexed`.

## Failed jobs

Ingestion and Slack-query jobs that exhaust their retries go to `ingestion-events-dlq` and `slack-query-events-dlq`. A failed delivery is marked `failed` in `ingestion_idempotency`, and redelivering it from GitHub runs it again. The sweep repairs the graph either way, so the ingestion DLQ matters mainly for discussion events and for inspection.

A Slack reply that fails to post retries rather than disappearing, and a retrieval outage still gets a reply. On shutdown the worker waits up to 30 seconds for running jobs, then exits, and BullMQ retries anything still running.

## Event dispatch

| Event | What happens |
| --- | --- |
| `push` | Default branch: enqueues a sync. Other branches and branch deletion: nothing. |
| `pull_request` | On `opened` and `synchronize`, writes a `pr` snapshot of the changed files. On `opened`, `edited` and `reopened`, embeds title and body. |
| `issues`, `issue_comment`, `pull_request_review`, `pull_request_review_comment` | Embeds text on actions that can change it, removes the embedding on `deleted`, and anchors review comments to the head snapshot or the current file. |
| `installation`, `installation_repositories` | Acknowledged; allowlist sync is `apps/api`'s job. |

## What's still not built {#whats-still-not-built}

Stubs throw `NotImplementedError` rather than silently no-op'ing, the convention [the repository map](/orientation/repository-map/) describes:

- **Slack/Discord processing** (`stripPii` throws unconditionally), matching [Chapter 8](/architecture/github-integration/)'s FR2 framing.
- **`processDocsGenerationJob`** and **`reconcileEmbeddings`**, per [Chapter 9 §7](/architecture/vector-search-and-llm/#step-7--gaps-and-build-order).
- **Code embeddings:** the graph holds code structure, but only discussion text is embedded.
- **Non-default branches:** only the default branch and PR snapshots enter the graph.

## Testing the pipeline

Unit tests construct jobs by hand and mock the `Pool`. The sync tests go further: they run against real Postgres with `FakeGithub`, an in-memory repository, and assert convergence (stored tree equals real tree) after each scenario. See [Chapter 13](/working-on-pacer/testing-strategy/) for how to enable them.

## Related docs

- [GitHub Integration](/architecture/github-integration/) — the webhook contract, event matrix, and worker-processing design this chapter implements
- [Vector DB & LLM Integration](/architecture/vector-search-and-llm/) — the embedding provider decision and pipeline this chapter wires into a real job handler
- [System Design](/architecture/system-design/) — the container view and ingestion-pipeline sequence diagram this worker is one half of
- [Repository Map](/orientation/repository-map/) — `apps/worker`'s file layout

---

**Continue to [Chapter 11: Frontend Design Strategy](/frontend/design-strategy/)** — the backend architecture is now covered end to end; next, the UI it's built to serve.
