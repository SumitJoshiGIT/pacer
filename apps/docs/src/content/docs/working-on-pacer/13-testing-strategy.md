---
title: 'Chapter 13: Testing Strategy'
description: TDD workflow, test layout, tooling, and CI expectations for Pacer.
slug: working-on-pacer/testing-strategy
---

:::note[Chapter 13 · Part III — Working on Pacer]
**What you'll learn:** what to test, where tests live, and what CI actually enforces before a PR can merge. **Builds on:** [Chapter 12](/working-on-pacer/developer-workflow/)'s PR checks, which this chapter explains in depth.
:::

Write tests that catch real regressions fast. Prefer deterministic unit tests close to business logic; keep expensive GitHub/LLM calls out of the default suite.

## Goals

- Fast unit tests for parsers, normalizers, and domain rules
- Focused integration tests for API ↔ queue ↔ worker boundaries
- E2E only for critical paths (indexing, webhook processing, billing gates)

## Tooling

| Layer | Tooling |
| --- | --- |
| Unit / shared | Vitest |
| React | `@testing-library/react` + Vitest + jsdom |
| API | Supertest or fetch against a test server |
| E2E | Playwright (optional) |
| Coverage | Vitest coverage / c8 |

Root scripts:

```bash
pnpm run test
pnpm run test:watch
pnpm run test:unit
```

## Where tests live

```text
apps/api/src/__tests__/          # API unit + integration
apps/worker/src/__tests__/       # worker processors + routing
packages/shared/src/__tests__/   # pure shared logic
apps/web/src/**/*.test.tsx       # UI components
```

## Real Postgres and Redis tests

Some tests skip unless pointed at real services, because mocks can't catch broken SQL or queue semantics. They cover migrations, the graph writer, repository sync, `GraphService`'s queries and BullMQ's job handling. Each test copies a template database, so runs stay isolated.

```bash
docker run -d --rm --name pacer-test-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=pacer_test \
  -p 127.0.0.1:55432:5432 -v "$PWD/infra/postgres/init.sql:/docker-entrypoint-initdb.d/init.sql:ro" ankane/pgvector:latest
docker run -d --rm --name pacer-test-redis -p 127.0.0.1:56379:6379 redis:7-alpine

export TEST_POSTGRES_URL=postgresql://postgres:postgres@127.0.0.1:55432/pacer_test
export TEST_REDIS_URL=redis://127.0.0.1:56379
pnpm run test && pnpm run test:api
```

The template must stay at `init.sql` with no migrations applied, since the tests apply them.

`apps/api/src/authorization.integration.spec.ts` plays the tenant-isolation attacks against a real database: a Lead promoting themselves, cross-org role edits, listing another tenant's data, webhook replays. Add to it whenever a query gains or loses a tenant scope.

## TDD cycle

1. Add a failing test next to the code under change
2. Run `pnpm run test:watch` and confirm the failure
3. Implement the minimal fix
4. Refactor once green
5. Keep external services mocked (GitHub, Slack, embedding APIs)

## What to test first

| Area | Examples |
| --- | --- |
| API | Webhook signature reject/accept, event normalization |
| Worker | Skip already-processed commits, route by event type |
| Shared | Queue names, shared types, sanitizers |
| Web | Critical dashboard states (indexing, error, live webhook) |

## CI expectations

`.github/workflows/ci.yml` runs on every push and PR to `main`, with Postgres and Redis as services, so the real-service tests above run there rather than skipping:

```bash
pnpm install --frozen-lockfile
pnpm run lint
pnpm run typecheck             # builds packages/shared first
pnpm run build
psql "$TEST_POSTGRES_URL" -f infra/postgres/init.sql
pnpm exec vitest run --coverage # worker and shared
pnpm run test:api
pnpm run test:web
```

Root `pnpm run test` only collects `__tests__` folders, so it covers worker and shared. `pnpm run ci` runs all of this locally.

Keep tests against live GitHub out of CI: they depend on someone else's repository and a shared rate limit.

## Related docs

- [Developer Workflow](/working-on-pacer/developer-workflow/)
- [GitHub Integration](/architecture/github-integration/)

---

**Continue to [Chapter 14: Contributing](/working-on-pacer/contributing/)** — how the tests above fit into the actual TDD workflow this project expects.
