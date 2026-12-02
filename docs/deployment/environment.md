# Deployment Environment

## Production-like Compose

`docker-compose.prod.yml` uses pinned `postgres:18.3-bookworm` and `nginx:1.28.0-alpine3.21` images plus pinned Node 22.22.0 Bookworm Slim build/runtime stages. The API and web images are multi-stage builds using `pnpm install --frozen-lockfile`; API runtime is produced by pnpm workspace deploy with production dependencies only, and web output is Next standalone. Containers run as a non-root `app` user except the one-shot storage initialization job.

Compose publishes Nginx on `NGINX_PORT` (default `3100`) for Web traffic and API on `API_PORT` (default `3101`) for direct API health and integrations. Nginx remains on both ingress and backend networks; the backend network is internal and contains PostgreSQL, API and web. PostgreSQL is not published to the host. PostgreSQL data and attachment data are named persistent volumes. Healthchecks gate migration, API, web, and Nginx readiness. Compose log files use the Docker JSON driver with bounded rotation.

## Required Variables

Copy `.env.production.example` to the ignored `.env.production`. Set unique values for `POSTGRES_PASSWORD` and `SESSION_SECRET`; do not commit the file. A fresh database receives the fixed first administrator `admin / admin`, while an existing administrator remains authoritative. `WEB_ORIGIN` is the browser origin, `API_ORIGIN` is the internal web-to-API URL, and the production Compose fixes private storage paths inside the containers. `SESSION_COOKIE_SECURE` defaults true and `ENABLE_SWAGGER` defaults false in production; both must be explicitly reviewed before any HTTP-only staging override.

`IMAGE_TAG` and `WEB_IMAGE_TAG` identify the API/migration and Web images currently deployed. The
repository HEAD is tracked separately in `private/deployment-state.json`; operational-only commits
do not force an image rebuild. Release packages without `.git` still require `source-info.json`
with a 40-character lowercase `commit` and an `imageTag` equal to its first 12 characters.

```bash
export IMAGE_TAG="$(git rev-parse --short=12 HEAD)"
```

The production update, backup, restore, health-check, and bootstrap-verification helpers derive it automatically. A `source-info.json` next to a real `.git` working tree never overrides Git HEAD.

## Boundaries

Production baseline does not configure TLS certificates, DNS, firewall rules, remote SSH, scheduled backups, production retention, or final LAN rollout. Those are LAN deployment or later operational work. Legacy Feishu migration is complete from Legacy migration and is not rerun by packaging commands.
