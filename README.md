# Pacer

Codebase & developer intelligence platform — ownership visibility, technical debt signals, and cited answers from code + chat.

## Documentation

**Live site:** [https://sumitjoshigit.github.io/pacer/](https://sumitjoshigit.github.io/pacer/)

| Section | Contents |
| --- | --- |
| [Getting Started](docs/orientation/02-getting-started.md) | Install, Docker infra, run API / worker / web |
| [Repository Map](docs/orientation/03-repository-map.md) | Monorepo map |
| [Developer Workflow](docs/working-on-pacer/12-developer-workflow.md) | Branching, PR checklist, troubleshooting |
| [Testing Strategy](docs/working-on-pacer/13-testing-strategy.md) | Test layout, real-service tests, CI |
| [System Design](docs/architecture/04-system-design.md) | End-to-end architecture, data model, request flows |
| [Authentication](docs/architecture/05-authentication.md) | Session vs JWT, Better Auth routes, OAuth flow |
| [Access and Inheritance](docs/architecture/06-access-and-inheritance.md) | How orgs, teams and projects grant access |
| [Roles and Permissions](docs/architecture/07-roles-and-permissions.md) | The permission catalog and route rules |
| [GitHub Integration](docs/architecture/08-github-integration.md) | Webhooks, onboarding, linking security |
| [Worker Architecture](docs/architecture/10-worker-architecture.md) | Repository sync, ownership history, discussions |
| [Final Project Report](docs/appendix/a-final-report.md) | Timeline, ownership, evaluation |
| [Agent Prompts](docs/appendix/b-agent-prompts.md) | Mentoring / architecture system prompts |
| [Code of Conduct](docs/working-on-pacer/15-code-of-conduct.md) | Contributor norms |

`docs/` at the repo root is a symlink to `apps/docs/src/content/docs` (edit markdown there). The Starlight site lives in `apps/docs`.

```bash
# run docs locally
pnpm --filter docs dev
# → http://localhost:4321/pacer/
```

## Apps

| Path | Role |
| --- | --- |
| `apps/web` | Next.js dashboard |
| `apps/api` | NestJS control-plane + webhook API |
| `apps/worker` | BullMQ ingestion workers |
| `apps/docs` | Starlight documentation site |
| `packages/shared` | Shared TypeScript types & queue helpers |
| `infra/postgres` | Postgres init SQL (pgvector) |

## Folder structure

```text
apps/
  api/
  web/
  worker/
  docs/          # Starlight site
docs/            # symlink → apps/docs/src/content/docs
infra/
  postgres/
packages/
  shared/
```

## Quick start

```bash
# 1. Install workspace deps
pnpm install --frozen-lockfile

# 2. Copy each app's env template and fill in real values — docker-compose
#    and each app read their own .env (gitignored), not the tracked
#    .env.example
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env
cp apps/worker/.env.example apps/worker/.env

# 3. Start Postgres + Redis (infra only — name the services explicitly, or
#    a bare `docker compose up` also builds/starts api/worker/web from their
#    Dockerfiles, which then fight step 5's pnpm dev processes for the same
#    ports). --build isn't needed here either: these two use prebuilt
#    images, not a local Dockerfile.
docker compose up -d postgres redis

# 4. Apply schema migrations. init.sql only runs on an empty volume, so
#    existing databases need this too, after every pull that adds a migration.
pnpm run db:migrate

# 5. Run services (separate terminals)
pnpm run dev:api
pnpm run dev:worker
pnpm run dev:web
```

Useful gates:

```bash
pnpm run typecheck
pnpm run build
pnpm run test
pnpm run ci
```

## License / conduct

See [Code of Conduct](docs/working-on-pacer/15-code-of-conduct.md). Contributions should follow the [Developer Workflow](docs/working-on-pacer/12-developer-workflow.md).
