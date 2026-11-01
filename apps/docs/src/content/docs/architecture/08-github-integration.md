---
title: 'Chapter 8: GitHub Integration'
description: GitHub App onboarding, webhooks, workers, and graph/vector persistence (FR1).
slug: architecture/github-integration
---

:::note[Chapter 8 · Part II — Architecture]
**What you'll learn:** how a repo gets connected, how its webhooks turn into queued jobs, and how those jobs become a commit-scoped code graph — FR1 end to end. **Builds on:** [Chapter 4](/architecture/system-design/)'s container map and [Chapter 7](/architecture/roles-and-permissions/)'s permission gates on the endpoints here.
:::

Design for **FR1**: connect repos via a GitHub App, ingest webhooks, process events in workers, and persist a commit-scoped code graph plus embeddings.

Out of scope here: FR2 (Slack/Discord ingestion details).

## Design constraints

1. **Postgres** stores graph structure and deterministic metadata only — never raw file contents
2. **Vector DB** (`pgvector`) stores embeddings for code and discussion text
3. Graph nodes reference vectors via `embedding_id`
4. Hashes, metrics, and dependency edges are computed **only in workers** (deterministic)

## End-to-end flow

```mermaid
flowchart LR
  U[User in App UI] --> API[Backend API]
  API --> CFG[Configure Repositories]
  CFG --> GHAPP[GitHub App Install/Reconfigure]
  GHAPP --> GH[GitHub]

  GH -->|installation / repo webhooks| WH[Webhook API]
  GH -->|push / PR / issues / comments| WH

  WH --> NORM[Verify + Normalize]
  NORM --> MQ[(Message Queue)]
  MQ --> WK[Ingestion Worker]

  WK --> DET[Deterministic Processing]
  DET --> PG[(Postgres Graph)]
  DET --> IDX[(Dependency Index)]

  WK --> EMB[Embedding Pipeline]
  EMB --> VDB[(Vector DB)]

  PG <-->|embedding_id| VDB

  WK --> OBS[Logs / Metrics / Traces]
  WK --> DLQ[(Dead Letter Queue)]
```

## Worker processing

```mermaid
flowchart TD
  Q[(Message Queue)] --> P1[Consume event]
  P1 --> P2[Verify repo state + idempotency]

  P2 -->|duplicate| P10[Ack / mark done]
  P2 -->|new| P3[Route by event type]

  P3 -->|push| P4[Fetch changed files / diff]
  P3 -->|pull_request| P5[Fetch PR delta + metadata]
  P3 -->|issues / comments / reviews| P6[Extract discussion payload]

  P4 --> P7[Compute tree hashes + metrics]
  P5 --> P7
  P7 --> P8[Update graph + deps]
  P8 --> PG[(Postgres Graph)]

  P6 --> P9[Build embedding inputs]
  P8 --> P9
  P9 --> P11[Upsert vectors]
  P11 --> VDB[(Vector DB)]

  P8 --> P10
  P11 --> P10

  P10 --> O[Observability]
  P8 -->|failure| R[Retry / reconcile]
  P11 -->|failure| R
  R --> DLQ[(Dead Letter Queue)]
```

## Webhook contract

### Headers every handler must read

- `X-GitHub-Event`
- `X-GitHub-Delivery`
- `X-Hub-Signature-256`

### Normalized queue payload

Normalize before enqueue:

| Field | Source |
| --- | --- |
| `delivery_id` | `X-GitHub-Delivery` |
| `event_type` | GitHub event name |
| `action` | Payload `action` when present |
| `repo_id` / `repo_full_name` | Repository |
| `installation_id` | GitHub App installation |
| `entity_id` | Commit SHA / PR / issue / comment id |
| `occurred_at` | Event timestamp |
| `payload_ref` | Pointer to stored raw payload |
| `idempotency_key` | Unique processing key |
| `schema_version` | e.g. `github.webhook.normalized.v1` |

### Event matrix

| Event | Worker treatment |
| --- | --- |
| `push` | Fetch changed files, recompute hashes/graph/deps, refresh embeddings |
| `pull_request` | Embed title/body; recompute code graph only when `head.sha` changes |
| `issues` | Embed title/body; update lifecycle state |
| `issue_comment` | Embed comment; attach issue/PR context |
| `pull_request_review` | Embed review body; link to PR/head SHA |
| `pull_request_review_comment` | Embed inline comment; link path/line/SHA when possible |
| installation / repo selection | Update allowlist and processing eligibility |

## Slack bindings

A channel binding belongs to a Slack installation, keyed on `(slack_installation_id, channel_id)`, and the worker matches on the event's workspace as well as its channel. One org binding an id can't affect another org.

## Repository onboarding

The sections below describe the original design. What's built is [repository sync](/architecture/worker-architecture/#repository-sync), which treats webhooks as hints and covers onboarding, missed events and force-pushes with one state comparison.

### Who may link what {#linking-security}

Connecting a repository starts a full index with that installation's token, so both steps are verified rather than trusting the browser.

**Linking an installation to an org** (`GET /github/setup`). `installation_id` is a query parameter anyone holding a state token can edit, so `linkInstallation` treats it as a claim:

| Installation | Outcome |
| --- | --- |
| Already linked to this org | `complete`, so reconfiguring works |
| Linked to another org | `denied`; it's never moved |
| Unlinked, and GitHub reports it was created after this install flow began | Linked, in a write that only succeeds while `org_id` is still `NULL` |
| Unlinked, but older than this flow | `unverified`; uninstall the app and connect again |
| Unknown to GitHub | `denied` |

The state token is single-use and lasts 15 minutes. The remaining gap is a race: someone holding a live token who supplies the id of an installation another org created during that same window, before that org's own callback lands. The other org would then see `denied`, so it's visible rather than silent. Closing it fully needs GitHub's "request user authorization during installation" setting and a check of the user's own installations, which adds an OAuth flow and a setting on the GitHub App.

**Connecting a repository** (`POST /projects/:id/repository`). The repo must appear in `available_repos` of an installation linked to the project's org.

**Permissions on `/projects/:id/...`:**

| Route | Requires |
| --- | --- |
| `GET repository`, `GET github/events` | `project:read` |
| `GET github/install-url`, `GET github/candidates` | `project:manage` |
| `POST repository`, `POST repository/sync`, `DELETE repository` | `project:manage` |

Single UX path: **Configure Repositories**.

1. User opens Configure Repositories
2. Redirect to GitHub install URL (or reconfigure if already installed)
3. Installation / selection webhooks update the allowlist
4. Repo stays non-live until indexing hits the required checkpoint

Suggested states: `connected` → `indexing` → `indexed` → `live_webhook` (also `disabled`, `error`).

Only process code-changing events in `live_webhook` (or explicitly queue them during `indexing`).

## Storage model

### Postgres graph (no raw code)

Stores nodes/edges for repo → commit → tree → file → symbol → dependency, plus:

- Deterministic hashes and metrics
- `embedding_id` references
- Event / idempotency markers

### Vector store

Stores embeddings for code entities and PR/issue/comment/review text, with metadata (`repo`, `commit_sha`, `path`, `symbol`, `author`, `source_type`).

### Versioning rules

- A **branch** is a mutable pointer (`head_sha`)
- A **tree** is an immutable commit-scoped snapshot
- Multiple branches on the same SHA share one tree snapshot
- “Update tree” means write the new commit snapshot and move the branch pointer — never mutate history

Dedup via a hash index (for example `entities_by_hash`) while keeping commit-scoped `tree_nodes`.

## Atomic updates

Prefer **Postgres + pgvector in one transaction**.

If vectors live outside Postgres, use a transactional outbox + reconciliation job (reliable, not strict cross-system ACID).

Recommended deterministic `embedding_id`:

```text
hash(repo_id + commit_sha + file_path + node_hash + source_type)
```

## Reliability, security, and backpressure

| Concern | Rule |
| --- | --- |
| Idempotency | Unique on `delivery_id` (plus deterministic fallback) |
| Lifecycle | `received → processing → done/failed` |
| Retries | Bounded backoff; exhausted → DLQ |
| Reconciliation | Every graph `embedding_id` must exist in vector store |
| Auth | HMAC-SHA256 verify `X-Hub-Signature-256`; reject with `401` |
| Replay | Enforce delivery uniqueness + time window |
| Rate limits | Back off on GitHub `403/429`; partition queues by repo |
| Ordering | Preserve order per `(repo_id, branch)`; parallelize across branches |
| Force-push | Reindex from merge-base (or full branch when needed) |

## Failure playbooks

| Failure | Response |
| --- | --- |
| Vector upsert fails | Keep graph/outbox pending; retry; DLQ + reconcile |
| Diff/file fetch fails | Bounded retry → targeted reprocess → branch/PR reindex |
| Hash/indexer fails | Mark unit failed with stage diagnostics; retry idempotent stages |

## Observability targets

Track: ingestion rate by event, queue lag, webhook→done latency, retry/DLQ counts, reconciliation backlog.

Alert on sustained retries, growing lag, or vector sync drift.

## MVP UI surfaces

1. Organization setup — install app, configure repos
2. Repository dashboard — state, last indexed SHA, webhook health
3. Indexing control — start index, cost estimate, progress
4. Events monitor — filter, status timeline, retry for admins
5. Code intelligence — dependency graph + linked discussion context

Roles: **Admin** (configure + retry), **Lead** (inspect + limited reprocess), **Developer** (read-only).

## Billing gates

`checkQuota` (`packages/shared/src/billing/meter-usage.ts`) decides whether a call may spend platform LLM tokens, for chat, Slack and docs generation alike:

| Situation | Result |
| --- | --- |
| Call on the org's own key (BYOM) | Allowed, with no platform spend |
| Prepaid credit left | Allowed |
| No plan chosen | Refused |
| `past_due`, `cancelled` or `inactive` | Refused |
| `trialing` or `active` with allowance left | Allowed |

Only Razorpay confirming payment makes a subscription active. An ended trial becomes `past_due`, and a plan change stays `inactive` until `subscription.activated` arrives. `subscription.charged` starts a new allowance period. Each org gets one trial. Webhook events are claimed by `x-razorpay-event-id`, so a redelivery applies once, and a late activation can't revive a cancelled subscription.

`BILLING_ENFORCEMENT=off` lifts all of this for local development, and the API refuses to boot with it in production.

Prices live in `infra/postgres/init.sql`, and a test holds the landing-page table to them.

## Startup infra profile

| Piece | Choice |
| --- | --- |
| API / webhooks | NestJS (Node.js TypeScript) behind a load balancer |
| Queue | Redis + BullMQ |
| Workers | 1–3 with per-repo concurrency caps |
| Database | Managed Postgres + pgvector |
| Payloads | Object storage references (not raw code in Postgres) |

## Related docs

- [Software Requirements](/orientation/what-pacer-is/)
- [Testing Strategy](/working-on-pacer/testing-strategy/)
- [Developer Workflow](/working-on-pacer/developer-workflow/)

---

**Continue to [Chapter 9: Vector DB & LLM Integration](/architecture/vector-search-and-llm/)** — what happens to the code and text this chapter ingests once it needs to be searchable and explainable.
