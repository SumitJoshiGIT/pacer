# Implementation resources

Practical tooling for building the prototype and running the evaluation
in [04-research-proposal.md](./04-research-proposal.md) — distinct from
[references.md](./references.md), which is the academic literature. This
is "what to install," not "what to cite."

## Git-as-substrate tooling

The whole design ([03-refined-design.md](./03-refined-design.md)) rests
on git doing the heavy lifting — non-destructive history, signed
authorship, content addressing — so the substrate layer is mostly about
picking how to drive git programmatically, not building a database.

- **[isomorphic-git](https://isomorphic-git.org/)** — pure-JS git
  implementation, runs in Node without shelling out to a system `git`
  binary. Best fit if the prototype stays in the same TypeScript stack as
  Pacer itself. Check current signing support before committing to it —
  historically weaker than native git for GPG/SSH signing, which is
  load-bearing here (verify against its docs, don't assume).
- **Native `git` CLI via `execa`** (already a dependency pattern common in
  Node tooling) — the safer default for anything involving real commit
  signing, since `git commit -S` / `git config gpg.format ssh` are native
  git features first. Slightly more friction (shelling out, parsing
  output) but no signing-support risk.
- **[nodegit](https://github.com/nodegit/nodegit)** — libgit2 bindings for
  Node. More complete git object-model access than isomorphic-git in some
  areas; check current maintenance status before depending on it, this
  project has had periods of slow upkeep historically.
- **[git notes](https://git-scm.com/docs/git-notes)** (built into git
  itself, no library needed) — this is the actual mechanism Design §2
  uses for leader commentary. No separate tooling required, just the
  native `git notes add --ref=<namespace>` / `git notes show` commands
  (or their equivalent in whichever git library is chosen above).

## Signing / key management

- **GPG** (`gnupg` — likely already available on any dev machine) — the
  traditional git commit-signing mechanism (`git commit -S`). Needs one
  keypair per simulated "instance" for the prototype.
- **SSH-based signing** (`git config gpg.format ssh`, supported natively
  since Git 2.34) — often simpler to provision at scale than GPG for a
  prototype with many simulated instances, since SSH keypairs are cheaper
  to generate and manage in bulk (`ssh-keygen -t ed25519` per instance).
  Matches the Ed25519 signing the Portable Agent Memory paper
  (`references.md`) uses.
- **[openpgp.js](https://openpgpjs.org/)** — if signature verification
  needs to happen in-process (JS) rather than by shelling out to `gpg
  --verify`.

## CRDT libraries (for Design §4's open hierarchy-merge problem)

This is the one piece of the design without a direct existing
implementation to copy — these are the closest available building blocks
to implement it *on top of*, not a ready-made solution.

- **[Yjs](https://github.com/yjs/yjs)** — the most production-hardened JS
  CRDT library, with tree/array types that already support move
  operations with defined concurrent-conflict semantics. The most
  promising starting point for representing a follower's feature→
  component hierarchy as a mergeable structure.
- **[Automerge](https://automerge.org/)** — the other major CRDT library
  (Rust core with JS bindings), also has list/map CRDTs and an active
  research-adjacent community (its authors publish on CRDT theory
  directly, useful if the reorganization-merge semantics need to be
  formalized for the paper itself, not just implemented).
- **[crdt.tech/papers.html](https://crdt.tech/papers.html)** — not
  software, but the standing bibliography for anyone who needs to go back
  to first principles on move-operation semantics specifically (this is
  where Merkle-CRDT and tree-move CRDT papers live).

## Multi-agent frameworks (for building the comparison baselines)

The research proposal names these as the systems to compare against —
needed to *implement the baselines*, not the design itself:

- **[LangGraph](https://github.com/langchain-ai/langgraph)** — for the
  orchestrator-authoritative baseline (direct write access to shared
  state).
- **[CrewAI](https://github.com/crewAIInc/crewAI)** — role-based
  multi-agent framework, a second orchestrator-authoritative baseline
  option, and the closest existing framework to a "blackboard-style"
  shared repository (its docs describe agents working like a real
  organization around shared context).
- **[AutoGen / AG2](https://github.com/ag2ai/ag2)** — Microsoft's
  multi-agent conversation framework (AutoGen was renamed/forked to AG2);
  a third option for the orchestrator-authoritative or conversational
  baseline.

## LLM providers (for actually running the instances)

Pacer's own multi-instance BYOM system (`apps/api/src/llm-config/`,
`packages/shared/src/llm/`) already wraps all of these behind one
provider-agnostic interface — worth reusing directly rather than
re-integrating each provider from scratch for the prototype:

- **[Ollama](https://ollama.com/)** — free, local, and the practical
  choice for running many simulated "instances" cheaply during
  development and for scripting adversarial/compromised-follower test
  cases without per-token API cost.
- Anthropic / Google Gemini / OpenAI / DeepSeek APIs — for the real
  evaluation runs once the prototype works, matching whichever providers
  the paper's evaluation section commits to.

## Evaluation / experiment infrastructure

- **A synthetic multi-agent task** — the research proposal
  ([04-research-proposal.md](./04-research-proposal.md)) suggests a
  simulated software project (several instances each "owning" a feature
  area) as the natural fit given where this idea originated; this can
  reuse Pacer's own `projects`/`tasks` schema directly as the simulation
  substrate rather than building a separate one.
- **Python scientific stack** (`numpy`, `pandas`, `scipy`) or a JS
  equivalent (`simple-statistics`, `d3-array`) — for computing the
  Identity Bias Coefficient (from `references.md`'s anonymization paper)
  and any other quantitative metrics across evaluation runs.
- **A scriptable "adversarial follower"** — no off-the-shelf tool for
  this; it needs to be hand-built as part of the prototype (a follower
  instance deliberately prompted/configured to misreport status, to
  measure corruption-propagation per sub-question 2 in the research
  proposal).

## Paper writing

- **LaTeX** — [Overleaf](https://www.overleaf.com/) (hosted, no local
  install) or a local TeX Live distribution.
- **AAMAS format** — AAMAS is the primary target venue named in
  `references.md` (D³MAS was presented there); use its official LaTeX
  template for submission formatting. NeurIPS/ICML/ACL templates as
  fallbacks if the scope shifts toward a more ML-systems or NLP framing.
- **`references.bib`** (already in this folder) — drops directly into a
  LaTeX project's bibliography; remember the standing caveat that author
  fields are intentionally blank and must be filled in from the real
  arXiv pages before submission.

## What's deliberately not listed here

Key-management-at-scale tooling (a real PKI, HSMs, etc.) — out of scope
per [03-refined-design.md](./03-refined-design.md)'s own "what this design
deliberately does not resolve" section. A prototype can use plain
GPG/SSH keypairs on disk; a real deployment would need more, but that's a
separate, later concern.
