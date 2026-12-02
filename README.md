<div align="center">

<img src="apps/web/public/brand/app-icon.png" alt="GridBase" width="96" />

# GridBase

An open-source, self-hosted multi-user table system (多维表格).

**English** · [简体中文](README.zh-CN.md) · [日本語](README.ja-JP.md)

[![License](https://img.shields.io/github/license/Flechazo-ran/gridbase)](LICENSE)
[![Release](https://img.shields.io/github/v/release/Flechazo-ran/gridbase)](https://github.com/Flechazo-ran/gridbase/releases)
![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-18-4169E1?logo=postgresql&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)

</div>

## About

GridBase lets a team build their own tables, link them together, and work on the same data in the browser. Everything runs on your own server: one PostgreSQL database, one API, one Web app, and Nginx in front.

It ships with an example business configuration for customer contracts, customers, standards, organizations, and participant lists (`business-configs/customer-contract-standard/`). You can use it as is or as a reference for your own tables.

> The user interface is currently available in Simplified Chinese only.

## Features

- **Tables and fields**: 13 field types: text, long text, number, currency, date, checkbox, single select, multi select, attachment, relation, lookup, rollup, and formula.
- **Formulas**: a typed formula engine (`packages/formula-engine`) with parsing, type checking, and evaluation limits.
- **Relations, lookup, rollup**: link records across tables and compute values from linked records.
- **Grid views**: filter, sort, group, hide, reorder, and freeze columns; save shared views per table.
- **Import and export**: XLSX and CSV, with a preview step before import.
- **Attachments**: private file storage with type and signature checks.
- **Members and permissions**: per-table access levels `none`, `view`, `edit`, `manage`, plus system admins.
- **Trash and audit log**: restore deleted tables, fields, and records; see who changed what.
- **Security**: Argon2id password hashes, database-backed sessions, login rate limiting.
- **Operations**: Docker Compose deployment, incremental deploys, and backup and restore scripts.

Not included yet: Kanban, calendar, and Gantt views.

## Tech Stack

| Part | Technology |
| --- | --- |
| Web | Next.js 16, React 19, Ant Design 5 |
| API | NestJS 11, Prisma 7 |
| Database | PostgreSQL 18 |
| Deployment | Docker Compose, Nginx |
| Tooling | pnpm workspaces, TypeScript, Jest, Vitest, Playwright |

## Quick Start (Docker)

Requirements: Docker Engine 24+ with Compose v2.20+. At least 2 CPU cores, 4 GB RAM, and 30 GB disk.

**1. Get the code and create the config**

```bash
git clone https://github.com/Flechazo-ran/gridbase.git
cd gridbase
cp .env.production.example .env.production

TAG=$(git rev-parse --short=12 HEAD)
sed -i.bak \
  -e "s/^IMAGE_TAG=.*/IMAGE_TAG=$TAG/" \
  -e "s/^WEB_IMAGE_TAG=.*/WEB_IMAGE_TAG=$TAG/" \
  -e "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 16)/" \
  -e "s/^SESSION_SECRET=.*/SESSION_SECRET=$(openssl rand -hex 32)/" \
  -e "s/^SESSION_COOKIE_SECURE=.*/SESSION_COOKIE_SECURE=false/" \
  .env.production && rm .env.production.bak
```

`SESSION_COOKIE_SECURE=false` lets you sign in over plain HTTP for a trial. Set it back to `true` once you serve GridBase over HTTPS.

**2. Build, initialize, and start**

```bash
dc() { docker compose --env-file .env.production -f docker-compose.prod.yml "$@"; }

dc build                          # first build takes several minutes
dc up -d --wait postgres
dc run --rm migrate               # create the database schema
dc run --rm seed                  # create the first administrator
dc run --rm storage-init          # prepare attachment storage
dc run --rm business-bootstrap    # create the example business tables
dc up -d --wait postgres api web nginx
```

**3. Sign in**

Open <http://localhost:3100> and sign in with `admin` / `admin`. **Change this password right away** from the account menu.

Optional: load fictional demo data (8 standards, 46 organizations, 200 contracts):

```bash
dc --profile initial-data run --rm initial-data
```

**Stop and start later**

```bash
dc stop
dc start postgres api web nginx
```

Never run `docker compose down -v` on a real installation: it deletes the database and attachment volumes.

## Deploy from Source

Use this for development, or to run GridBase without building containers for the apps. PostgreSQL still runs in Docker.

Requirements: Node.js 22+, pnpm 10+, Docker with Compose v2.

```bash
git clone https://github.com/Flechazo-ran/gridbase.git
cd gridbase
cp .env.example .env
sed -i.bak "s/^SESSION_SECRET=.*/SESSION_SECRET=$(openssl rand -hex 32)/" .env && rm .env.bak

pnpm install
pnpm db:generate                  # generate the Prisma client (required before build)
pnpm build                        # build shared packages, API, and Web

./start-local.sh                  # start PostgreSQL, apply migrations, start API and Web
pnpm db:seed                      # create the first administrator (admin / admin)
pnpm --filter @gridbase/api business:bootstrap   # create the example business tables
```

- Web: <http://localhost:3100>
- API: <http://localhost:3101/api>, Swagger UI at <http://localhost:3101/api/docs>

Check or stop the local services with `./status-local.sh` and `./stop-local.sh`. Logs are in `private/logs/local/`.

## Production Deployment

For a long-running server, use the deployment scripts instead of the manual Compose steps. Copy `.env.production.example` to `.env.production`, fill in the values, then:

```bash
export PROJECT_DIR=$(pwd)
./deploy-server.sh --force        # first install: build everything and run all init jobs
./deploy-server.sh                # later updates: rebuild only what changed since the last deploy
./start-server.sh                 # daily start (no build, no data jobs)
./stop-server.sh                  # daily stop (keeps all data)
./scripts/backup.sh               # back up the database and attachments
```

`deploy-server.sh` needs Node.js on the host. It records the last successful deployment in `private/deployment-state.json` and only touches the services affected by the changed files.

Put GridBase behind HTTPS (for example a reverse proxy in front of port 3100) and keep `SESSION_COOKIE_SECURE=true`.

See [docs/deployment](docs/deployment/README.md) for the full runbook, environment reference, and backup and restore.

## Configuration

Main settings in `.env.production`:

| Variable | Description | Default |
| --- | --- | --- |
| `IMAGE_TAG` / `WEB_IMAGE_TAG` | Image tags for API and Web, normally the 12-character Git commit | required |
| `POSTGRES_PASSWORD` | Database password | required |
| `SESSION_SECRET` | Session signing secret, at least 32 characters | required |
| `NGINX_PORT` | Port for the Web UI | `3100` |
| `API_PORT` | Port for direct API access | `3101` |
| `WEB_ORIGIN` | Public URL of the Web UI, used for CORS | `http://localhost:3100` |
| `SESSION_COOKIE_SECURE` | Send the session cookie only over HTTPS | `true` |
| `SESSION_TTL_HOURS` | Session lifetime | `12` |
| `PASSWORD_MIN_LENGTH` | Minimum password length | `10` |
| `ENABLE_SWAGGER` | Serve API docs at `/api/docs` | `false` |

## Project Structure

```text
apps/
  api/                 NestJS API, Prisma schema and migrations
  web/                 Next.js Web app
packages/
  formula-engine/      formula parser, type checker, evaluator
  shared/              types shared by API and Web
business-configs/      example business configuration and import templates
docker/                Nginx config
docs/                  API, architecture, and deployment docs
scripts/               local, deployment, backup, restore, and test scripts
tests/e2e/             Playwright end-to-end tests
```

## Development

```bash
pnpm lint                         # ESLint
pnpm typecheck                    # TypeScript
pnpm --filter @gridbase/api test  # API unit tests
pnpm --filter @gridbase/web test  # Web unit tests
pnpm test:e2e                     # Playwright end-to-end tests
```

Integration tests (`pnpm test:records`, `pnpm test:views`, and others) need the local PostgreSQL from `./start-local.sh`. Each one creates and drops its own temporary database.

## Documentation

- [API reference](docs/api/)
- [Architecture](docs/architecture/)
- [Deployment](docs/deployment/README.md)
- [Example business configuration](docs/business/customer-contract-standard.md)

The documentation is written in English or Chinese.

## Contributing

Issues and pull requests are welcome. Before opening a pull request, run `pnpm lint`, `pnpm typecheck`, and the unit tests.

## License

[MIT](LICENSE)
