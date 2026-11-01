---
title: 'Domain Docs'
description: How engineering skills consume this repo's domain documentation.
---

# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase.

This repo is **multi-context**: a pnpm workspace with five independent packages, each with its own real, distinct domain vocabulary (auth/billing sit differently from retrieval, which sits differently again from leader orchestration or the Slack integration).

## Before exploring, read these

- **`CONTEXT-MAP.md`** at the repo root, if it exists: it points at one `CONTEXT.md` per context. Read each one relevant to the topic.
- **`docs/adr/`** at the repo root: system-wide decisions that cut across packages.
- **`apps/<name>/docs/adr/`** or **`packages/<name>/docs/adr/`**: context-scoped decisions for the package you're about to touch.

If any of these files don't exist, **proceed silently**. Don't flag their absence; don't suggest creating them upfront. The `domain-modeling` skill (reached via `grill-with-docs` or `improve-codebase-architecture`) creates them lazily when terms or decisions actually get resolved.

## File structure

```
/
├── CONTEXT-MAP.md                     ← points at each context below
├── docs/adr/                          ← system-wide decisions (schema, deploy topology, cross-package contracts)
├── apps/
│   ├── api/
│   │   ├── CONTEXT.md                 ← auth, billing/Razorpay, BYOM/LLM config, retrieval, leader orchestration, Slack, RBAC
│   │   └── docs/adr/
│   ├── web/
│   │   ├── CONTEXT.md                 ← dashboard/org/project UI, chat + citation pinning, design system
│   │   └── docs/adr/
│   ├── worker/
│   │   ├── CONTEXT.md                 ← BullMQ queues, ingestion pipeline, docs-generation, Slack query processing
│   │   └── docs/adr/
│   └── docs/
│       ├── CONTEXT.md                 ← the Astro docs/course site itself
│       └── docs/adr/
└── packages/
    └── shared/
        ├── CONTEXT.md                 ← LLM provider clients, retrieval primitives, billing/meter-usage, crypto, github/graph types shared across apps
        └── docs/adr/
```

Each `CONTEXT.md` and `docs/adr/` pair is created lazily, the first time a session in that context actually resolves a term or a decision worth recording — not upfront by this file.

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in that context's `CONTEXT.md`. Don't drift to synonyms the glossary explicitly avoids.

If the concept you need isn't in the glossary yet, that's a signal: either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `domain-modeling`).

## Flag ADR conflicts

If your output contradicts an existing ADR (root or context-scoped), surface it explicitly rather than silently overriding:

> _Contradicts `apps/api/docs/adr/0002-...md` (per-instance BYOM grants), but worth reopening because…_
