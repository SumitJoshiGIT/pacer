# Provenance-Tiered, Asymmetric-Authority Documentation for Multi-Agent Systems

A research workspace, separate from the Pacer product itself. This started
as an ad-hoc idea for how Pacer's leader-orchestration concept
([docs Chapter 18](../../apps/docs/src/content/docs/architecture/18-leader-orchestration.md))
might structure its shared documents, then got surveyed against current
literature and refined into a standalone research direction. Nothing here
is implemented in the product; this is paper-writing material.

## Status

Idea captured → literature surveyed → design refined → research topic
proposed. Not yet: a written paper, a prototype, or an evaluation.

## How to read this folder

1. **[01-original-idea.md](./01-original-idea.md)** — the idea as first
   proposed, verbatim, plus a clarified restatement. Start here to see
   what's original vs. what came from the literature pass.
2. **[02-literature-survey.md](./02-literature-survey.md)** — six research
   threads the idea touches, each with what's already established and
   what's still open, organized so you can see exactly which parts of the
   original idea already have precedent and which don't.
3. **[03-refined-design.md](./03-refined-design.md)** — the idea rebuilt on
   top of what the survey found: a git-native substrate, comment-vs-commit
   authority, CRDT-mergeable reorganization, anti-sycophancy structure for
   peer critique.
4. **[04-research-proposal.md](./04-research-proposal.md)** — the specific
   gap in the literature this refined design fills, a falsifiable research
   question, named baselines, and an evaluation plan. This is the part
   meant to become an actual paper's introduction/related-work/method
   sections.
5. **[references.md](./references.md)** — every paper cited above,
   annotated, plus how to keep this list current as the field moves (it's
   moving fast — several of the closest papers are from mid-2026).
   **[references.bib](./references.bib)** — the same list in BibTeX for
   whenever LaTeX writing starts.
6. **[resources.md](./resources.md)** — practical implementation
   tooling (git libraries, signing, CRDT libraries, multi-agent
   frameworks for the comparison baselines, eval infrastructure,
   paper-writing tools) — what to install, as distinct from what to cite.

## One-paragraph summary of where this landed

The original idea — followers write, a leader can only comment, everything
carries a distinct signature, and structure changes non-destructively — is
sound, and pieces of it already have real precedent (asymmetric
comment-only authority, git-native signed agent memory, Merkle-DAG
provenance for agent memory transfer all exist separately in the current
literature). What doesn't exist anywhere found in this survey is the
*combination*: all three tiers (raw / leader-annotated / peer-critiqued)
as distinct, differently-authored, signed, non-destructively-mergeable
layers, with an authority model that constrains the leader as strictly as
multi-agent security research usually only worries about constraining
followers. That combination, and the question of whether it actually
reduces corruption from *either* direction better than the shared-mutable-
context and orchestrator-authoritative baselines everyone else uses, is
the open research question — see
[04-research-proposal.md](./04-research-proposal.md).
