# Literature survey

Six threads, each mapped to the specific part of the original idea it
bears on. "Established" means multiple independent sources converge on
it; "open" means a single paper or an acknowledged unsolved problem.

## 1. Filesystem/git as agent memory substrate

*Bears on: the `.info`/`.follower`/`.peer` folders themselves, and the
non-destructive modification requirement.*

**Established.** Using the filesystem as durable, external agent memory
is no longer a niche idea — it's the dominant 2026 convention. `AGENTS.md`
sitting at a repo root, read at session start and appended to over time,
has been adopted by 60,000+ open-source projects since its August 2025
release and is read natively by GitHub Copilot, Cursor, Google's Jules,
Windsurf, Zed, and Claude Code (Anthropic's own memory tool exposes memory
as a directory of files behind six file operations; Claude Code gives
every subagent a persistent `MEMORY.md`, with the agent itself instructed
to reorganize the file when it grows too long). This is the single
strongest piece of existing validation for the original idea's basic
premise — "agents keeping durable state as files, not just context-window
tokens" is now mainstream practice, not speculative.

Two papers push this further toward exactly the original idea's shape:

- **Git Context Controller** (Wang et al., arXiv:2508.00031) — elevates
  agent context to a persistent, navigable workspace with explicit
  COMMIT/BRANCH/MERGE/CONTEXT operations, enabling milestone-based
  checkpointing and hierarchical retrieval.
- **GitOfThoughts** (arXiv:2606.14470) — stores an agent's reasoning tree
  as an actual git repository: every scored thought is a commit, scores
  are git notes, outcomes are tags, retrieval is `git log` over the
  agent's own history. Explicitly explores **signed commits (`git commit
  -S`)** and native refs/tags as first-class properties of the memory
  system — this is close to a direct precedent for "distinct signature"
  in the original idea, just applied to one agent's own reasoning trace
  rather than a multi-party leader/follower exchange.
- **AgentGit** (arXiv:2511.00628) — an infrastructure layer on LangGraph
  giving multi-agent workflows git-like commit/revert/branch, so agent
  trajectories can be compared and explored rather than only replayed
  linearly.
- **"Before the Pull Request: Mining Multi-Agent Coordination"**
  (arXiv:2606.19616) — stores an agent issue tracker as an append-only
  event log in git refs, rebuilding issue state by CRDT merge. This is
  the closest single precedent found for "group by channel, then
  non-destructively fold into structure": an append-only log plus
  CRDT-merged materialized state is exactly that pattern, just applied to
  issue tracking rather than documentation.

**Open:** none of these combine git-native signed provenance with a
*leader/follower authority asymmetry*. They're all either single-agent
memory or symmetric multi-agent coordination — nobody's git-based agent
memory system currently distinguishes "the orchestrator can annotate but
not commit" from "any participant can commit."

**Caution worth carrying into the design:** *Filesystem-Based Memory for
LLM Agents: Organization, Evolution, and Sustainability* (arXiv:2607.26637)
found that a memory store degrades over long horizons — duplicates,
contradictions, stale facts, content on one subject scattered across many
files — and that **naively having an LLM continuously rewrite its own
memory bank can degrade quality below the no-memory baseline**. This is a
direct, evidence-backed argument for the original idea's own instinct
("modify the structure non-destructively") — but it also means
non-destructiveness alone isn't sufficient; reorganization itself needs to
be a deliberate, reviewable act, not a silent background process. See
Design §2 in [03-refined-design.md](./03-refined-design.md).

## 2. Blackboard architectures / shared-memory coordination

*Bears on: whether a shared multi-tier folder tree is even the right
coordination primitive, vs. direct messaging.*

**Established, and it's the right family.** Blackboard systems — agents
interacting indirectly through a shared, structured workspace rather than
via direct messages — are a decades-old AI architecture (Hearsay-II) that
current multi-agent LLM work has revived directly. *LLM-based Multi-Agent
Blackboard System for Information Discovery in Data Science*
(arXiv:2510.01285) and the *Hitchhiker's Guide to Agentic AI* survey
(arXiv:2606.24937) both frame it as: no central task assignment, requests
broadcast on the shared space, each agent autonomously decides whether to
engage. MetaGPT is cited as the canonical production example — a
centralized repository where software-development agents post status,
code, and issue resolutions, enabling fast consensus without every agent
messaging every other agent directly.

This validates the original idea's basic shape (a shared, structured,
file-based space instead of point-to-point leader↔follower messages for
everything) — but note the key difference the original idea introduces:
blackboard systems as described in this literature have **no authority
asymmetry**. Anything on the blackboard is equally writable by any
participant. The comment-only leader constraint is not a blackboard-system
idea; it's imported from elsewhere (§6 below).

## 3. CRDTs and non-destructive concurrent editing

*Bears on: "modify the structure non-destructively," specifically what
happens when two followers reorganize concurrently.*

**Established as the standard answer to this exact problem, outside the
agent-systems literature.** Conflict-free Replicated Data Types
(Shapiro et al., the original overview at arXiv:1806.10254; see also the
living bibliography at crdt.tech/papers.html) are data structures built
from commutative operations, so concurrent edits converge to the same
state regardless of arrival order, with no central coordinator required.
This is the mechanism behind Google Docs-style concurrent editing and
"local-first" software. **Merkle-CRDTs** (Merkle-DAGs combined with
CRDTs — the mechanism IPFS itself uses) are the specific variant relevant
here: they add content-addressing and tamper-evidence on top of ordinary
CRDT convergence.

**Open, specifically for this idea:** every CRDT paper found treats the
*document content* as the thing being concurrently edited. None treat the
**hierarchy/structure itself** (which folder a document currently lives
under, i.e., a follower's feature→component reorganization) as the
CRDT-mergeable object. That's a real gap the original idea's "modify the
structure non-destructively" requirement sits directly in — see Design §2.

## 4. Multi-agent debate, critique, and self-correction

*Bears on: the `.peer/` critique folder — is peer critique actually
reliable?*

**Established, and the finding is a serious caution, not a green light.**
Multi-agent debate is widely deployed on the assumption that peer review
filters hallucinations, but recent work finds three specific, measured
failure modes:

- **Sycophantic conformity** — agents uncritically adopt a majority
  answer, with modal adoption rates up to **85.5%**.
- **Contextual fragility** — a peer's rationale destabilizes a previously
  *correct* answer, with a measured vulnerability rate up to **70.0%**.
- **Consensus collapse** — plurality voting discards a correct answer that
  was already present in the pool.
  (*The Cost of Consensus: Isolated Self-Correction Prevails Over
  Unguided Homogeneous Multi-Agent Debate*, arXiv:2605.00914; *Not All
  Flips Are Conformity: Decomposing Stance Convergence in Multi-Agent LLM
  Debate*, arXiv:2606.00820.)

The root cause identified is **identity bias**: agents respond differently
depending on whether information appears to originate from themselves or
a peer. *Measuring and Mitigating Identity Bias in Multi-Agent Debate via
Anonymization* (arXiv:2510.07517, ACL 2026) formalizes this as an
identity-weighted Bayesian update and proposes **response anonymization**
— stripping identity markers so agents can't distinguish "self" from
"peer" — as a mitigation, along with an Identity Bias Coefficient (IBC)
metric to quantify it.

**Direct implication for the original idea:** a `.peer/` folder that
straightforwardly labels *which* instance wrote each piece of critiqued
content is exactly the setup this research shows is vulnerable to
sycophancy and identity bias. This is the single most important finding
to carry into the refined design — see Design §4.

## 5. Provenance, signed attribution, and trust in agent-generated content

*Bears on: "distinct signature," and the general trust/corruption
question raised when this whole line of work started (Chapter 18).*

**Established as an active, fast-moving subfield**, not a solved problem.
*From Agent Traces to Trust: A Survey of Evidence Tracing and Execution
Provenance in LLM Agents* (arXiv:2606.04990) is a survey-level anchor
covering provenance representation, evidence attribution, tool-use
provenance, runtime guardrails, and provenance-bearing memory as
distinct, still-developing methodological directions. Within it, the
single closest precedent to the original idea's three-tier folder split
is:

- **Portable Agent Memory: A Protocol for Provenance-Verified Memory
  Transfer Across Heterogeneous LLM Agents** (arXiv:2605.11032) — a
  Merkle-DAG provenance structure using **BLAKE3 content-addressing and
  Ed25519 root signing**, giving tamper-evident verification of memory
  *derivation chains*, plus **capability-based access control with scoped
  tokens for selective disclosure** across agents. This is close to a
  direct precedent for "distinct signature" done properly (cryptographic,
  not just a text label) and for the idea of different parties having
  different, scoped rights over the same memory object — but it's framed
  as memory *transfer* between heterogeneous agents, not as an ongoing,
  jointly-edited document with an authority asymmetry baked in.

Two more relevant, narrower results: *LLM Self-Recognition: Steering and
Retrieving Activation Signatures* (arXiv:2606.06315) notes that LLM
generations "often lack an intrinsic link to a responsible author" —
i.e., attribution has to be added structurally, it doesn't fall out of
the model itself, which is exactly why an explicit signature scheme (as
opposed to just trusting whichever instance claims authorship) is
necessary. *Who Wrote the Book? Detecting and Attributing LLM
Ghostwriters* (arXiv:2603.28054) argues attribution needs to identify a
*specific* model/instance, not just human-vs-machine, for accountability
to mean anything — directly supporting "distinct signature" per
participant rather than one generic "AI-authored" marker.

## 6. Asymmetric authority ("the leader can comment, not modify")

*Bears on: the single most specific, load-bearing constraint in the
original idea.*

**Established, and directly on point** — this is the strongest single
find of the whole survey. *If You Want Coherence, Orchestrate a Team of
Rivals: Multi-Agent Models of Organizational Intelligence*
(arXiv:2601.14351) describes a hierarchy where **an orchestrator cannot
modify a subagent's output — it can only review and approve or reject
it.** Critics hold veto authority, not advisory input; work flows
producer → critic → (only if approved) onward; rejections are resolved
locally within the producing team rather than escalating or seeking peer
consensus. The paper frames this explicitly as **trust minimization**:
constraining what the orchestrator itself is allowed to do to a
subagent's work, not (only) constraining what a subagent can do to the
orchestrator.

This is close to a direct precedent for "the leader can make comments,
not direct modifications" — with one real difference worth treating as
the refinement opportunity, not a flaw: that paper's authority is a
**binary veto** (approve/reject), not free-form, addressable commentary
on specific pieces of content. The original idea's version — rich
commentary, attached to specific docs/sections, signed, sitting alongside
(not gating) the follower's own continued edits — is a strictly richer
interaction model than binary veto, and nothing found in this survey
implements that richer version.

Two adjacent, more security-framed results worth knowing about: WorkOS's
practitioner guide on securing agent delegation independently arrives at
"the orchestrator maintains a complete view... each downstream agent
operates independently and is unaware of the others' existence" as a
containment pattern (relevant if `.peer/` critique visibility should be
restricted, not fully open); and *OMNI-LEAK: Orchestrator Multi-Agent
Network Induced Data Leakage* (arXiv:2602.13477) is a reminder that the
orchestrator/leader role itself is a documented attack surface for data
exfiltration, not just a trust anchor — relevant to why NFR-5.1 in
[Chapter 18](../../apps/docs/src/content/docs/architecture/18-leader-orchestration.md)
scopes leader authority to a project's existing grants rather than
treating "leader" as an unconditionally trusted role.

## 7. Content-addressed / hierarchical knowledge organization

*Bears on: "feature-wise then component-wise hierarchically," and
"reference to the `.info` docs" rather than copying content.*

Two close, very recent (2026) precedents:

- **D³MAS: Decompose, Deduce, and Distribute for Enhanced Knowledge
  Sharing in Multi-Agent Systems** (arXiv:2510.10585, presented at AAMAS
  2026) — a three-stage pipeline (decompose incoming information, deduce
  what's relevant to which existing knowledge, distribute it to the right
  place) that is the closest existing formalization of "group by input
  channel, organize, query, then fold into structure."
- **Astrolabe: A Content-Addressable Hypergraph for Semantic Knowledge
  Management** (arXiv:2604.10435) — content-addressed, hash-identified
  knowledge nodes, extending the IPFS-style content-addressing idea from
  files to a semantic hypergraph. Relevant to "reference to the `.info`
  docs" — a reference-by-hash rather than reference-by-mutable-path is
  the more robust version of what the original idea is describing.
- **Deliberative Curation: A Protocol for Multi-Agent Knowledge Bases**
  (arXiv:2606.00007) — worth flagging as the paper whose title alone is
  closest to "what is this idea, formally," even though its exact
  mechanism wasn't fully surfaced by this pass; a priority read for the
  next update of this survey (see [references.md](./references.md)).

## Summary table: what already has precedent vs. what's genuinely open

| Piece of the original idea | Status | Closest precedent |
| --- | --- | --- |
| Files as durable agent memory | Established, mainstream | AGENTS.md convention; Anthropic's memory tool |
| Signed, distinct authorship per contributor | Established mechanism exists | GitOfThoughts (signed commits); Portable Agent Memory (Ed25519 signing) |
| Leader/orchestrator restricted to comment, not edit | Established, direct precedent | "Team of Rivals" (binary veto — richer commentary is the open part) |
| Non-destructive document *content* merging | Established (CRDTs) | crdt.tech; Merkle-CRDTs |
| Non-destructive *structure/hierarchy* merging (reorganizing folders) | **Open** — no paper found treats hierarchy itself as CRDT-mergeable | Adjacent: append-only issue log + CRDT merge (arXiv:2606.19616) |
| Peer critique reliability | Established **failure modes**, mitigation proposed | Identity bias / anonymization (arXiv:2510.07517) |
| Three-tier epistemic split (raw / annotated / peer-reviewed) as distinct signed layers | **Open** — no paper found combines all three as one system | Closest partial: Portable Agent Memory (two-party provenance, no peer-critique tier) |
| Channel-grouped ingestion → organize → non-destructive fold | Established pipeline shape | D³MAS (decompose/deduce/distribute) |
