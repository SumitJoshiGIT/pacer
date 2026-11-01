## Agent skills

### Issue tracker

Issues and specs live as GitHub issues on `SumitJoshiGIT/pacer`, via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`), unchanged. See `docs/agents/triage-labels.md`.

### Domain docs

Multi-context: a `CONTEXT-MAP.md` at the root points at one `CONTEXT.md` per package (`apps/api`, `apps/web`, `apps/worker`, `apps/docs`, `packages/shared`), each created lazily as real domain terms get resolved. See `docs/agents/domain.md`.
