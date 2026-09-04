# Research proposal

## Working title

**"Comment, Don't Command: Asymmetric-Authority, Provenance-Tiered
Documentation for Trustworthy Multi-Agent Collaboration"**

(Alternative, more formal framing for a submission title: *Bidirectional
Trust Minimization in Multi-Agent Knowledge Bases via Asymmetric Write
Authority and Signed Provenance Tiers*.)

## The gap, precisely

The survey ([02-literature-survey.md](./02-literature-survey.md)) found
every individual mechanism this idea needs, in isolation:

- Asymmetric orchestrator authority exists — but only as a binary
  approve/reject veto ("Team of Rivals," arXiv:2601.14351), not rich,
  addressable commentary that coexists with continued follower authorship.
- Signed, content-addressed agent memory exists — but as either one
  agent's own reasoning trace (GitOfThoughts) or point-to-point transfer
  between two agents (Portable Agent Memory), never as a standing,
  multi-party, multi-tier shared document space.
- Peer critique exists and is well-studied — but the literature's own
  finding is that it's *unreliable by default* (sycophancy up to 85.5%,
  fragility up to 70%), and no work found combines its proposed fix
  (identity anonymization) with a signed-provenance documentation system.
- Non-destructive concurrent merging exists (CRDTs) — but only ever
  applied to document *content*, never to the *hierarchy* a multi-agent
  system organizes its own knowledge into.

**Nobody found in this survey combines all of this into one system where
a single design decision — restrict the leader to commentary, never
commits — is used to bound corruption risk from *both* directions at
once**: current multi-agent security research (Sentinel Agents, trust-
chain-attack literature, referenced in
[Chapter 18](../../apps/docs/src/content/docs/architecture/18-leader-orchestration.md))
is almost entirely about protecting an orchestrator *from* a compromised
sub-agent. This design is explicitly symmetric: it also bounds what a
compromised or overreaching *leader* can do to a follower's own record,
using the same mechanism.

## Research question

> Does an asymmetric-authority, provenance-tiered documentation protocol
> — where a leader agent may only annotate (never directly modify)
> signed, content-addressed follower-authored artifacts, and peer
> critique is anonymized at point-of-use — reduce **both**
> leader-induced and follower-induced corruption in a multi-agent
> knowledge base, relative to (a) shared-mutable-context baselines
> (blackboard-style, e.g. MetaGPT's shared repository) and (b)
> orchestrator-authoritative baselines (supervisor-model frameworks —
> LangGraph, CrewAI, AutoGen — where the orchestrator can rewrite shared
> state directly)?

Broken into testable sub-questions:

1. **Leader-corruption containment.** If the leader role is compromised
   (adversarially or by misconfiguration), how much of the shared
   knowledge base can it alter, under this design vs. the two baselines?
   (Hypothesis: near-zero direct alteration under this design, since the
   leader has no commit path to follower content — measured as "% of
   `.info`/`.follower` content the leader role can change without a
   follower's own signed commit.")
2. **Follower-corruption propagation.** If one follower is compromised
   and reports false status/critique, how far and how fast does that
   propagate to other followers' own accepted knowledge, under this
   design vs. baselines? (Hypothesis, informed by the trust-chain-attack
   literature: propagation is *slower*, not eliminated, because
   anonymized peer critique still requires the receiving follower to
   choose to fold it in — a behavioral, not structural, gate. This
   hypothesis should be treated as the weakest part of the design and
   tested honestly, not assumed to succeed.)
3. **Peer-critique reliability.** Does point-of-use anonymization
   (Design §3) actually reduce the measured Identity Bias Coefficient
   (arXiv:2510.07517's own metric) in this specific documentation-critique
   setting, or does the effect from that paper's debate setting fail to
   transfer?
4. **Reorganization safety.** Does treating hierarchy moves as signed,
   reviewable CRDT operations (Design §4) actually prevent the memory-
   degradation failure mode documented in arXiv:2607.26637, measured as
   knowledge-retrieval accuracy before/after several rounds of
   follower-initiated reorganization?

## Why this is a good thesis-scale (not paper-scale-only) topic

Each sub-question above is independently measurable with a small
prototype and a synthetic or semi-synthetic multi-agent task (e.g., a
simulated software project with several LLM instances each "owning" a
feature area, one of them adversarially scripted to test corruption
containment). That gives a natural chapter structure:

1. Related work (the survey in this folder, formalized).
2. System design (the refined design in this folder, formalized as a
   protocol specification — commit/note/CRDT-op grammar).
3. Corruption-containment evaluation (sub-questions 1–2).
4. Peer-critique-reliability evaluation (sub-question 3).
5. Reorganization-safety evaluation (sub-question 4).
6. Discussion of what this does *not* solve (key management, cost —
   named honestly in Design §"What this design deliberately does not
   resolve").

## Named baselines to implement or approximate for comparison

- **Shared-mutable-context**: a MetaGPT-style shared repository where any
  agent can write any entry (blackboard architecture, survey §2).
- **Orchestrator-authoritative**: a LangGraph or CrewAI supervisor
  topology where the orchestrator has direct write access to shared
  state (the default mode of those frameworks, survey §1/§6).
- **Binary-veto** (a third, narrower baseline worth including since it's
  the closest existing precedent): the "Team of Rivals" approve/reject
  model itself, to isolate how much of the benefit comes from *any*
  authority asymmetry vs. specifically from *rich, addressable*
  commentary.

## Immediate next steps (not yet done)

1. Read *Deliberative Curation: A Protocol for Multi-Agent Knowledge
   Bases* (arXiv:2606.00007) in full — flagged in the survey as the
   closest-titled paper not yet fully reviewed; it may already cover part
   of sub-question 1–2 and should be read before claiming novelty there.
2. Formalize the commit/note/CRDT-op grammar sketched in
   [03-refined-design.md](./03-refined-design.md) §4 precisely enough to
   implement a minimal prototype.
3. Decide the evaluation task (synthetic software-project simulation is
   the natural fit given this idea originated from Pacer, but a
   domain-neutral task would generalize the paper's claims better — worth
   a deliberate choice, not a default).
4. Recheck [references.md](./references.md)'s tracked arXiv categories
   before writing begins — several of the closest papers here are from
   mid-2026, meaning this is an active area and new directly-relevant
   work is plausible between now and a submission deadline.
