---
title: 'Chapter 18: Leader Orchestration'
description: A designed-not-built leader/follower model where one LLM instance acts as scrum master over the org's other BYOM instances and human teammates, built entirely on the existing per-instance access-grant system — with a first-class answer for the "corrupted follower" trust problem every multi-agent design like this has to solve.
slug: architecture/leader-orchestration
---

:::note[Chapter 18 · Part IV — Product Direction]
**What you'll learn:** the leader/follower model — one LLM instance coordinating the org's other instances and its human project members — why "a follower can corrupt the leader" is the central risk this design exists to contain, and how containment falls entirely out of the access-grant system already shipped rather than a new trust primitive. **Builds on:** [Chapter 9](/architecture/vector-search-and-llm/)'s provider-agnostic LLM plumbing, and the per-org multi-instance BYOM system shipped this session — `llm_provider_configs` and `llm_instance_grants` (`apps/api/src/llm-config/`), `RoleService.getEffectiveRoleIds` (`apps/api/src/role/role.service.ts`). Note this is a *different* BYOM direction from the one Chapter 9 itself flags as "not built" (per-tenant/client credential BYOM for a deployed instance, System Design §17) — that idea is still exactly as undesigned as Chapter 9 says. What this chapter builds on is the per-*org* multi-instance system, which is real and shipped.
:::

Every team that wires several LLM instances into one project eventually asks the same question: who's coordinating them? Right now in Pacer, nothing is — each chat message picks one instance (`project-chat-section.tsx`'s per-message picker) and that instance answers alone, with no memory of what the org's other instances are doing or what a human teammate already said about the same feature elsewhere. The gap this chapter designs for: a **leader** instance that sits above the others, relays status and clarification between them, watches timelines, and knows who — human or instance — is actually working on what.

The interesting engineering problem here isn't "how do you get an LLM to coordinate other LLMs" — several mature frameworks already answer that. It's: **once a leader trusts what its followers report, what stops a corrupted or compromised follower from feeding it false status that then propagates to everyone else?** That question, raised explicitly during this design's review, is what most of this chapter is actually about.

## Why this design, not the obvious alternatives

| Precedent | What it gets right | Why it's not the model to copy directly |
| --- | --- | --- |
| AutoGen (Microsoft) | Clean multi-agent conversation abstraction, pluggable roles | Agent identity is just a name string — no concept of an authenticated, revocable grant behind "who's allowed to be a follower here" |
| CrewAI | Role/task decomposition (a "crew" with defined responsibilities) mirrors the scrum-master framing well | Trust between agents is implicit — any agent in the crew can say anything to any other, no isolation if one is compromised |
| LangGraph | Explicit state machine for agent hand-offs — the closest precedent for an auditable leader→follower exchange | A graph-execution library, not an access-control model; still assumes every node is trustworthy |
| MetaGPT | Simulates a real software team's roles (PM, architect, engineer) end to end | Optimized for autonomous one-shot project generation, not standing orchestration over an ongoing, human-in-the-loop project |
| Geekbot / Standup-bot (Slack) | Proven UX for async status collection from *humans* — exactly the "ask a teammate for clarification" half of this design | Purely human-facing; no notion of coordinating AI agents at all |

None of these frameworks were built assuming their agents might be adversarial toward the leader. Pacer's version has to, because a "follower" here can be an LLM instance running on a key and endpoint an org member configured — including a self-hosted Ollama instance the org has direct control over and could misconfigure, and including any instance whose provider-side behavior an org doesn't fully control. The design below treats that as the default assumption, not an edge case.

## FR-6 at a glance

| ID | Requirement |
| --- | --- |
| FR-6.1 | An instance can be designated a project's leader; every other instance already granted to that project is automatically a follower under it — no separate follower-registration step |
| FR-6.2 | The leader can request a status update or ask for clarification from a specific follower instance, or from a specific human teammate, when they're the one working on the relevant feature |
| FR-6.3 | The leader relays information between followers and teammates (a decision one instance/person made becomes visible to the others working nearby) without any one participant needing to poll the others directly |
| FR-6.4 | Timelines derive from and write back to the existing `tasks` table — the leader doesn't own a second, competing notion of what's due when |
| FR-6.5 | Every leader↔follower exchange is captured in an append-only audit log a human can inspect after the fact |

## Design 1 — Leader designation and automatic followership (FR-6.1)

```sql
-- Illustrative — not applied to infra/postgres/init.sql. One leader per project.
ALTER TABLE projects ADD COLUMN leader_llm_instance_id UUID REFERENCES llm_provider_configs(id) ON DELETE SET NULL;
```

No new "who can be a follower" table is needed. An instance's *followership* under a project's leader is exactly the fact that `llm_instance_grants` already records for that `(instance_id, project_id)` pair — the same row that lets it appear in the chat picker (Chapter 9 / `resolveAccessibleInstances`, `apps/api/src/llm-config/llm-config.service.ts`) is what makes it a follower once the project has a leader designated. Revoking a grant simultaneously removes an instance from the chat picker *and* strips its followership — one row, one meaning, no second place for that fact to drift out of sync.

Setting `leader_llm_instance_id` reuses the exact same validation `setProjectDefault` already applies to `default_llm_instance_id` (an instance must already hold a grant on the project before it can be designated) — a project can no more appoint an ungranted instance as leader than it can make one the chat default.

## Design 2 — Status requests and clarification (FR-6.2)

```sql
-- Illustrative — not applied. Structured, schema-validated exchange only — see Trust boundary below.
CREATE TABLE leader_clarification_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  leader_instance_id UUID NOT NULL REFERENCES llm_provider_configs(id) ON DELETE CASCADE,
  -- exactly one of these two is set — a request always targets one participant
  target_instance_id UUID REFERENCES llm_provider_configs(id) ON DELETE CASCADE,
  target_user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  subject_task_id UUID REFERENCES tasks(id) ON DELETE SET NULL,
  question TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'answered', 'expired')),
  answer TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  answered_at TIMESTAMPTZ,
  CHECK (num_nonnulls(target_instance_id, target_user_id) = 1)
);
```

"Ask other team members for clarification if they are working on the specific feature" resolves to a lookup, not a new capability: `subject_task_id`'s `tasks.assignee_id` (`infra/postgres/init.sql`'s existing `tasks` table) tells the leader exactly who to address a human clarification request to — the same assignment data the Kanban board already shows, not a parallel "who's working on what" registry the leader has to keep in sync itself.

Delivery reuses existing plumbing on both sides:
- To a human: a row in the existing `notifications` table (`NotificationStreamService`, `apps/api/src/notification/`) — the leader's clarification request shows up exactly where every other in-app notification already does, not a new inbox.
- To a follower instance: the same synthesis call path every chat message already takes (`RetrievalService.synthesize`, `apps/api/src/retrieval/retrieval.service.ts`), with the leader's question as the prompt and `instanceId` pinned to the target follower — the leader isn't granted any new way to reach an instance, it's routing through the identical authenticated call every human chat message makes.

## Design 3 — Relaying information between participants (FR-6.3)

The leader's relay function is a read of `leader_clarification_requests.answer` rows plus `tasks`/`token_usage_events`-style summarization, written back out as new `leader_clarification_requests` rows addressed to whoever else is affected — deliberately **not** a shared scratchpad every participant can read and write directly. That distinction matters for the trust boundary below: every fact that reaches a second participant passed through the leader's own synthesis first, so there's one place — not N — where a downstream consumer's exposure to a single bad input is bounded.

## Design 4 — Timelines (FR-6.4)

No new timeline concept. The leader reads `tasks.due_date`/`status` and, when it proactively flags something at risk, it does so the same way a human lead would: a clarification request addressed to `tasks.assignee_id`, and — if the org grants it `project:tasks:manage`-equivalent authority (reusing `RoleService.getEffectiveRoleIds`/`PermissionsGuard`, `apps/api/src/common/authorization/`, exactly as-is) — a normal `UPDATE tasks` through the existing task-service path, not a leader-specific write route.

## Trust boundary: containing a corrupted follower

This is the chapter's answer to the concern that shaped the whole design, not an afterthought bolted on at the end:

1. **Followers submit structured data, never instructions.** A follower's report is a `leader_clarification_requests.answer` — plain text answering a specific question — never something the leader parses as a command to execute (query a table, call another instance, change a grant). The leader's own action space is fixed code, not something a follower's text can reach into.
2. **Authority never exceeds the follower's existing grant.** A follower instance can only ever be asked about, or asked to act within, projects it already holds an `llm_instance_grants` row for — the same boundary that already governs whether it can answer a chat message at all. Compromising one follower doesn't grant it reach into a project it was never granted on.
3. **Every exchange is audit-logged and attributable.** `leader_clarification_requests` is append-only and keyed to a specific `leader_instance_id`/`target_instance_id` pair — an org can always answer "what did the leader tell instance X, and when" after the fact, the same way `token_usage_events` already gives a full accounting of who answered what.
4. **Conflicting reports escalate to a human, the leader never silently arbitrates.** If two followers (or a follower and a human) give contradictory status on the same `subject_task_id`, the leader's job is to surface the conflict as its own clarification request to the task's assignee — not to pick a winner. This is the direct structural answer to "corruption by a follower": a single bad actor can produce a wrong answer, but it cannot get the leader to *assert* that answer as settled fact to the rest of the team without a human seeing the disagreement first.
5. **No open follower endpoint.** Every leader↔follower exchange rides the same authenticated, per-org API surface a human's own chat session uses (`JwtAuthGuard`/`PermissionsGuard`) — there is deliberately no separate protocol port an unauthenticated or external client could speak to pose as a follower. This is what rules out the literal, wide-open Model Context Protocol framing: an MCP server exposed to arbitrary external clients is exactly the attack surface point 5 exists to avoid.

## Not scheduled

Everything above is a considered design, not a commitment — same status as the per-tenant BYOM direction Chapter 9 already flags as captured-but-undesigned. No table, endpoint, or UI in this chapter exists in `infra/postgres/init.sql` or the running app today. It's written down so that if/when this gets prioritized, the access-control question — the part every naive "leader agent" design gets wrong first — is already answered by reusing what's already shipped, not invented from scratch under deadline pressure.

## Related docs

- [Chapter 1: What Pacer Is](/orientation/what-pacer-is/) — FR-6, NFR-5
- [Chapter 9: Vector DB & LLM Integration](/architecture/vector-search-and-llm/) — provider-agnostic LLM plumbing this design routes every leader↔follower exchange through, and the distinct (still-undesigned) per-tenant BYOM direction this chapter is not about
- [Chapter 6: Access & Inheritance](/architecture/access-and-inheritance/) — the effective-permission resolution this design reuses for follower authority and human clarification targeting
- [Chapter 16: Collaboration & Impact Analytics](/architecture/collaboration-and-impact-analytics/) — the other Part IV chapter, same "market-researched, schema-sketched, not yet built" treatment

---
