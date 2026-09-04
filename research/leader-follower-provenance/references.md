# References

**Important accuracy note before using any of these in an actual
submission:** this list was built from web-search result snippets, not by
opening and reading each paper directly. Titles and arXiv IDs below were
cross-checked across multiple search results and are believed accurate,
but **author names were not reliably captured by the search pass** — the
BibTeX file deliberately omits an `author` field for that reason rather
than guessing. **Before citing any of these formally, open the actual
arXiv page (`arxiv.org/abs/<id>`) and pull the real author list, venue,
and abstract yourself.** Treat this list as a well-targeted starting
point for a real literature review, not a substitute for reading the
papers.

## Core — directly load-bearing for the refined design

| Paper | arXiv | Why it matters here |
| --- | --- | --- |
| If You Want Coherence, Orchestrate a Team of Rivals: Multi-Agent Models of Organizational Intelligence | [2601.14351](https://arxiv.org/abs/2601.14351) | Direct precedent for "leader can't modify, only comment" — as a binary veto. The refinement target. |
| Portable Agent Memory: A Protocol for Provenance-Verified Memory Transfer Across Heterogeneous LLM Agents | [2605.11032](https://arxiv.org/abs/2605.11032) | Merkle-DAG + Ed25519 signed provenance, capability-scoped access — closest precedent for "distinct signature" done cryptographically. |
| GitOfThoughts: Version-Controlled Reasoning and Agent Memory You Can Replay, Diff, and Merge | [2606.14470](https://arxiv.org/abs/2606.14470) | Signed commits (`git commit -S`) and refs/tags as agent-memory primitives — the git-native substrate this design builds on. |
| Measuring and Mitigating Identity Bias in Multi-Agent Debate via Anonymization | [2510.07517](https://arxiv.org/abs/2510.07517) (ACL 2026: *When Identity Skews Debate*) | The anonymization mechanism `.peer/` critique is built on, and the Identity Bias Coefficient metric for evaluating it. |
| D³MAS: Decompose, Deduce, and Distribute for Enhanced Knowledge Sharing in Multi-Agent Systems | [2510.10585](https://arxiv.org/abs/2510.10585) (AAMAS 2026) | The decompose/deduce/distribute pipeline the ingestion design (§5) adopts directly. |
| Filesystem-Based Memory for LLM Agents: Organization, Evolution, and Sustainability | [2607.26637](https://arxiv.org/html/2607.26637) | The caution that naive self-rewriting memory degrades below no-memory baseline — motivates treating reorganization as a first-class reviewable event. |

## Git/filesystem-as-memory

- Git Context Controller: Manage the Context of LLM-based Agents like Git — [2508.00031](https://arxiv.org/abs/2508.00031)
- AgentGit: A Version Control Framework for Reliable and Scalable LLM-Powered Multi-Agent Systems — [2511.00628](https://arxiv.org/abs/2511.00628)
- Before the Pull Request: Mining Multi-Agent Coordination — [2606.19616](https://arxiv.org/pdf/2606.19616)
- AGENTS.md — not a paper, an open convention (agents.md) adopted by 60,000+ repos; cite as evidence filesystem-based agent memory is now mainstream practice, not just a research idea.

## Blackboard / shared-memory coordination

- LLM-based Multi-Agent Blackboard System for Information Discovery in Data Science — [2510.01285](https://arxiv.org/abs/2510.01285)
- The Hitchhiker's Guide to Agentic AI: From Foundations to Systems — [2606.24937](https://arxiv.org/pdf/2606.24937)
- Beyond Self-Talk: A Communication-Centric Survey of LLM-Based Multi-Agent Systems — [2502.14321](https://arxiv.org/pdf/2502.14321)
- Memory in LLM-based Multi-agent Systems: Mechanisms, Challenges, and Collective — TechRxiv preprint (no arXiv ID found; located via techrxiv.org, re-search by title to confirm current link before citing)

## CRDTs / non-destructive concurrent editing

- Conflict-free Replicated Data Types: An Overview (Shapiro et al.) — [1806.10254](https://arxiv.org/abs/1806.10254)
- crdt.tech — living bibliography of CRDT papers, not a single paper: [crdt.tech/papers.html](https://crdt.tech/papers.html)
- Merkle-CRDTs: Merkle-DAGs meet CRDTs — the IPFS-adjacent mechanism combining content-addressing with CRDT convergence (search via title; a ResearchGate copy was found, prefer the original venue/DOI when citing formally)

## Multi-agent debate / critique failure modes

- The Cost of Consensus: Isolated Self-Correction Prevails Over Unguided Homogeneous Multi-Agent Debate — [2605.00914](https://arxiv.org/abs/2605.00914)
- Not All Flips Are Conformity: Decomposing Stance Convergence in Multi-Agent LLM Debate — [2606.00820](https://arxiv.org/pdf/2606.00820)
- Cross-Context Review: Improving LLM Output Quality by Separating Production and Review Sessions — [2603.12123](https://arxiv.org/pdf/2603.12123)

## Provenance, attribution, signed authorship

- From Agent Traces to Trust: A Survey of Evidence Tracing and Execution Provenance in LLM Agents — [2606.04990](https://arxiv.org/abs/2606.04990)
- LLM Self-Recognition: Steering and Retrieving Activation Signatures — [2606.06315](https://arxiv.org/pdf/2606.06315)
- Who Wrote the Book? Detecting and Attributing LLM Ghostwriters — [2603.28054](https://arxiv.org/pdf/2603.28054)
- Implicit Identity Technologies for LLMs: Fingerprinting and Watermarking across Datasets, Models, and Generated Content — [2605.29245](https://arxiv.org/pdf/2605.29245)
- Cited but Not Verified: Parsing and Evaluating Source Attribution in LLM Deep Research Agents — [2605.06635](https://arxiv.org/html/2605.06635v1)

## Trust boundaries / security (the "corrupted follower" thread, carried over from Chapter 18's own research)

- If You Want Coherence, Orchestrate a Team of Rivals (see Core, above)
- OMNI-LEAK: Orchestrator Multi-Agent Network Induced Data Leakage — [2602.13477](https://arxiv.org/pdf/2602.13477)
- Sentinel Agents for Secure and Trustworthy Agentic AI in Multi-Agent Systems — [2509.14956](https://arxiv.org/pdf/2509.14956)
- When Child Inherits: Modeling and Exploiting Subagent Spawn in Multi-Agent Networks — [2605.08460](https://arxiv.org/pdf/2605.08460)
- A Systematic Survey of Security Threats and Defenses in LLM-Based AI Agents: A Layered Attack Surface Framework — [2604.23338](https://arxiv.org/pdf/2604.23338)

## Content-addressed / hierarchical knowledge organization

- Astrolabe: A Content-Addressable Hypergraph for Semantic Knowledge Management — [2604.10435](https://arxiv.org/html/2604.10435v1)
- Deliberative Curation: A Protocol for Multi-Agent Knowledge Bases — [2606.00007](https://arxiv.org/pdf/2606.00007) — **priority unread paper**, flagged in the research proposal as needing a full read before any novelty claim is finalized.
- MedBeads: An Agent-Native, Immutable Data Substrate for Trustworthy Medical AI — [2602.01086](https://arxiv.org/pdf/2602.01086) — domain-specific analogue (immutable substrate), useful for the related-work section even though it's healthcare-specific.

## Living resources — how to keep this list current

This is a fast-moving area; several of the closest papers above are from
mid-2026, meaning directly-relevant new work is plausible on any given
week. To keep this list current without re-running a full search pass
every time:

- **arXiv categories to watch**: `cs.MA` (Multiagent Systems) is the
  primary one; `cs.CL` (Computation and Language) and `cs.AI` catch the
  LLM-specific work that doesn't get tagged `cs.MA`. arXiv supports
  saved-search RSS/email alerts on category + keyword combinations
  (e.g., "multi-agent" AND "provenance", "agent memory" AND "signed").
- **Venue to watch**: AAMAS (International Conference on Autonomous
  Agents and Multiagent Systems) — D³MAS above was presented there in
  2026, and it's the natural home venue for this exact topic. Also worth
  watching: NeurIPS/ICML/ICLR agent workshops, and ACL/EMNLP for the
  identity-bias/debate thread specifically (the anonymization paper
  above is ACL 2026).
- **Living bibliography**: [TsinghuaC3I/Awesome-Memory-for-Agents](https://github.com/TsinghuaC3I/Awesome-Memory-for-Agents)
  on GitHub — a maintained collection of agent-memory papers, found
  during this survey and worth checking periodically rather than
  re-searching from scratch.
- **crdt.tech/papers.html** — the standing CRDT bibliography, for the one
  thread of this design (structure-as-CRDT) that's genuinely open and
  worth monitoring for anyone else attempting the same extension.
