---
title: 'Chapter 2: Getting Started'
description: Install dependencies and run the Pacer stack locally.
slug: orientation/getting-started
---

:::note[Chapter 2 · Part I — Orientation]
**What you'll learn:** how to get Postgres, Redis, the API, the worker, and the web app all running on your machine. **Builds on:** [Chapter 1](/orientation/what-pacer-is/)'s picture of what these pieces are for.
:::

Get a working local environment in a few minutes. You will run Postgres/Redis via Docker, then start the API, worker, and web app.

## Prerequisites

| Tool | Notes |
| --- | --- |
| Node.js LTS + pnpm | Use the same major version as CI when possible; `corepack enable` picks up the pinned pnpm version |
| Docker + Docker Compose | Required for Postgres and Redis |

Clone the monorepo and work from the repository root (not `apps/docs/`). Markdown lives at `docs/` (symlink into the Starlight content collection).

## 1. Install dependencies

```bash
pnpm install --frozen-lockfile
```

This installs workspace packages under `apps/*` and `packages/*`.

## 2. Configure environment

Each app owns its own env file, split by who actually reads each variable:

```bash
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env
cp apps/worker/.env.example apps/worker/.env
```

Fill in real values in each. These `.env` files are gitignored — `docker-compose.yml`'s per-service `env_file` and each app's own env loading read `apps/*/.env`, never the tracked `.env.example` templates.

## 3. Start infrastructure

```bash
docker compose up -d postgres redis
```

Brings up Postgres (with init SQL) and Redis for queues, detached. Name the services explicitly — a bare `docker compose up` also builds and starts `api`/`worker`/`web` from their own Dockerfiles, which then compete with step 4's `pnpm dev` processes for the same ports. `--build` isn't needed here either: `postgres`/`redis` use prebuilt images, not a local Dockerfile.

Then apply schema migrations. `init.sql` only runs on an empty volume, so existing databases need this too, after any pull that adds a file to `infra/postgres/migrations`:

```bash
pnpm run db:migrate
```

Run this before starting the API, and restart the API if it was already running. Until the schema matches what Better Auth expects, every `/api/v1/auth/*` route returns 500 with `SchemaMismatchError`, and a running API keeps failing after you migrate.

Google and GitHub sign-in stay off until `GOOGLE_CLIENT_ID`/`GOOGLE_SECRET` and `GITHUB_CLIENT_ID`/`GITHUB_SECRET` are set. The API logs a warning for each missing provider at boot, and those buttons show an error. Email sign-in works without them.

## 4. Start application services

Open three terminals from the repo root:

```bash
pnpm run dev:api
```

```bash
pnpm run dev:worker
```

```bash
pnpm run dev:web
```

| Service | Role |
| --- | --- |
| `dev:api` | HTTP API, health checks, webhook ingress |
| `dev:worker` | BullMQ consumers (GitHub/Slack processors) |
| `dev:web` | Next.js dashboard |

## Verify

- API health responds (check your API health route)
- Worker logs show a successful Redis connection
- Web app loads in the browser

## Next steps

- [Developer Workflow](/working-on-pacer/developer-workflow/) — branching, PR checklist, common failures
- [Testing Strategy](/working-on-pacer/testing-strategy/) — where tests live and how to run them
- [Repository Map](/orientation/repository-map/) — what each package owns
- [GitHub Integration](/architecture/github-integration/) — webhook → queue → graph/vector flow

---

**Continue to [Chapter 3: Finding Your Way Around the Repo](/orientation/repository-map/)** — now that it's running, a map of what you're actually looking at.
