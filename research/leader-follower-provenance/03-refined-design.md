# Refined design

Same shape as the original idea — three tiers, distinct signatures,
leader comments only, non-destructive reorganization, channel-grouped
ingestion — rebuilt on top of what the survey found so each piece has a
concrete mechanism instead of being a design intention.

## 1. Substrate: a real git repository, not a bespoke format

Every mechanism the original idea needs already exists in git, validated
by three independent papers doing versions of this for agent memory
(GitOfThoughts, Git Context Controller, AgentGit — see survey §1):

- **Distinct signature → signed commits.** Each participant (a follower
  instance, the leader instance, a peer instance) signs its own commits
  with its own key. GitOfThoughts already demonstrates `git commit -S` as
  an operational property of agent-memory systems; Portable Agent Memory
  goes further with Ed25519 root signing over a Merkle-DAG. Either gives
  cryptographic, non-repudiable authorship — strictly stronger than a
  text "signed by X" convention, and it composes with `git log
  --show-signature` for free auditability.
- **Non-destructive by construction.** Git history is append-only at the
  object level; nothing is destroyed by a normal commit, only superseded
  in the working tree. "Modify the structure non-destructively" is git's
  default behavior, not something to build.
- **`.info/` = the follower's own working tree**, committed and signed by
  that follower alone.

## 2. `.follower/` — leader authority as git notes, not commits

This is the direct refinement of the original idea's "leader can comment,
not modify" rule, and it's where the "Team of Rivals" precedent
(survey §6) gets extended rather than just copied: that paper's
orchestrator authority is a binary approve/reject veto. Here, the leader's
authority is modeled as **`git notes` attached to a specific commit**,
never a commit to the file content itself:

```
git notes --ref=leader-commentary add -m "..." <follower-commit-sha>
```

This makes the constraint structural, not procedural: there is no git
operation available to the leader's credentials that rewrites a
follower's file content, only one that attaches a note to a commit
someone else made. A follower's own next commit can address the note (or
not) — the leader's commentary never blocks or overwrites the follower's
next edit, matching FR-6.2/NFR-5.2 in
[Chapter 18](../../apps/docs/src/content/docs/architecture/18-leader-orchestration.md#trust-boundary-containing-a-corrupted-follower).
Because a note is content-addressed to the exact commit it's attached to,
this also gives **diff-hunk-level commentary for free** — the same
anchoring idea Pacer's own [Chapter 16](../../apps/docs/src/content/docs/architecture/16-collaboration-and-impact-analytics.md)
already uses for human PR review comments, here applied to agent-to-agent
commentary instead of human-to-human.

## 3. `.peer/` — content-addressed, and anonymized by default

Two changes from the original idea, both direct responses to survey §4's
finding that naive peer critique measurably suffers from sycophantic
conformity (up to 85.5%) and contextual fragility (up to 70%):

- **Critique references a commit hash, not a mutable path.** A peer
  critiquing `.info/auth/login.md` doesn't reference the file — it
  references the exact commit SHA it read, the same content-addressing
  Astrolabe and Portable Agent Memory both use. If the follower updates
  the doc afterward, old critique doesn't silently become attached to new
  (uncritiqued) content.
- **Critique is anonymized at the point the follower reads it.** Applying
  *Measuring and Mitigating Identity Bias via Anonymization*
  (arXiv:2510.07517) directly: when a follower is deciding whether to
  fold a piece of peer critique into its own `.info/`, the critique's
  *content* is visible but the critiquing instance's identity is stripped
  from that decision context (the signature still exists in the
  underlying git object for later audit — anonymization is applied at
  the point of *use*, not the point of *storage*, so accountability isn't
  lost, only in-the-moment identity bias). The full attribution stays
  recoverable via the commit's real signature whenever a human wants to
  audit who said what.

## 4. Reorganization as a first-class, reviewable, CRDT-mergeable event

The genuinely open problem from survey §3 and §1: no existing CRDT work
treats the *hierarchy itself* (which folder a doc lives under, as a
follower reorganizes feature-wise then component-wise) as the
concurrently-mergeable object, and *Filesystem-Based Memory for LLM
Agents* found that letting an LLM silently rewrite its own memory
structure can degrade it below no-memory baseline. Two design responses:

- **A reorganization is itself a signed, described commit** — `git mv`
  operations plus a commit message explaining the new hierarchy's
  rationale — never a silent side effect of some other operation. This
  makes structure evolution auditable and, per the "Team of Rivals"
  pattern, still comment-able by the leader even though it can't be
  reverted by the leader directly.
- **Represent a move as a CRDT operation, not a raw file move**, using
  the Merkle-CRDT pattern (survey §3): a `move(node, new_parent,
  timestamp)` op that commutes with concurrent moves from the same or
  other participants, resolved by last-writer-wins-per-node or an
  explicit tie-break rule, rather than a raw filesystem rename that has
  no defined behavior under concurrent execution. This is the one piece
  of this design without a direct existing implementation to point to —
  it's the concrete engineering content of the research gap identified in
  [04-research-proposal.md](./04-research-proposal.md).

## 5. Ingestion: decompose → deduce → distribute, grouped by channel

Directly adopting D³MAS's three-stage shape (survey §7) for "group by
input channel type, organize, query, then modify non-destructively":

1. **Decompose** — incoming information (a GitHub webhook payload, a
   Slack message, a leader clarification request, another follower's
   `.info` doc) is kept provenance-distinct at the point of entry; never
   merged across channel types before processing.
2. **Deduce** — for each decomposed unit, determine which existing
   node(s) in the follower's own feature→component hierarchy it's
   relevant to (a retrieval/matching step, not a rewrite step).
3. **Distribute** — write the new material into the right location,
   referencing (by commit hash, per §3) the originating `.info` doc or
   channel event rather than inlining it unattributed, as a new signed
   commit.

## What this design deliberately does not resolve

Named honestly, not hidden:

- **Conflict resolution policy for the CRDT hierarchy-move operation** is
  sketched (§4) but not fully specified — this is real, unfinished design
  work, not an oversight. It's the central open question the research
  proposal is built around.
- **Key management** for per-instance signing (where an instance's
  private key lives, how it's rotated, what happens if one is
  compromised) is out of scope for this design pass — it inherits
  whatever key-management approach the underlying platform (Pacer's own
  `llm_provider_configs`/encryption-at-rest pattern, or a real PKI) uses,
  rather than inventing a new one.
- **Cost.** Every commit, note, and CRDT op is a real write; this design
  has not been evaluated for the storage/compute overhead of running it
  at the frequency an active multi-instance project would generate.
