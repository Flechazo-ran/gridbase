# Production Runbook

Production baseline packages the API, web application, PostgreSQL migration job, attachment volume, and Nginx ingress as a single local or LAN deployment. LAN deployment covers the final LAN rollout and is intentionally outside this runbook.

## Prerequisites

- Docker Desktop with Compose v2.
- A reviewed `.env.production` created from `.env.production.example`.
- A long random `POSTGRES_PASSWORD` and `SESSION_SECRET` (at least 32 characters).
- A disposable restore or staging database before any formal deployment.

The repository `.dockerignore` excludes `.env*`, `private`, `reports`, `storage`, dumps, archives, and build/test output. No secret or legacy source file is part of an image build context.

## Deploy, Start And Stop

首次部署或 release 升级执行 `./deploy-server.sh`。日常启动只执行 `./start-server.sh`，停止只执行 `./stop-server.sh`。

部署命令先比较上次成功应用部署 commit 与当前 HEAD，再只 build/recreate 受影响的 API 或 Web。
仅 Prisma 变化运行 migration；管理员 seed、storage-init 与 business bootstrap 不再在普通增量
部署中无条件执行。`--force` 才执行完整安全部署动作。日常启动不会运行这些任务。Nginx publishes Web on 3100 and the API publishes 3101; PostgreSQL remains private to the backend network。See [Business Bootstrap and Backup Boundaries](business-bootstrap.md) for the structure/data/file backup split.

The ordered `seed` job creates `admin / admin` only when the database has no active administrator. It is idempotent and never overwrites an existing administrator, including a renamed administrator or a changed password. Do not manually run seed or business bootstrap after `up`; first-login password change is optional.

```bash
./stop-server.sh
docker compose --env-file .env.production -f docker-compose.prod.yml logs --tail=100 api web nginx
```

Stopping without `-v` preserves both named volumes. Never use `down -v` for a formal deployment.

Before rebuilding a routine release, remove only the stopped one-shot service containers so they cannot retain references to an image that will be replaced:

```bash
docker compose --env-file .env.production -f docker-compose.prod.yml rm -f migrate seed storage-init business-bootstrap
```

Do not add `-v`. The protected Git update script performs this cleanup automatically and runs its explicitly ordered one-shot jobs with `--no-deps`, preventing Compose from recreating extra dependency containers behind `run --rm`.

## Production-like Acceptance

Use a dedicated Compose project, disposable PostgreSQL volume, disposable attachment volume, and HTTP-only staging credentials. `SESSION_COOKIE_SECURE=false`, `ENABLE_SWAGGER=true`, and port `3080` are staging-only overrides. The Production baseline proxy fixture uses only sanitized data and performs:

- login and forced password change through Nginx;
- PDF/text/PNG plus an exact 20MB upload and byte-identical download;
- attachment remove, Trash restore, remove, and purge;
- CSV/XLSX export plus CSV preview, validate, and commit;
- Viewer download, Viewer write rejection, and no-permission download concealment;
- container restart and down/up without `-v` persistence;
- PostgreSQL plus attachment-volume backup and API-level restore verification.

Do not run this write fixture against `internal_multitable` or migrated business tables.

## Runtime Security

Production defaults are `SESSION_COOKIE_SECURE=true` and `ENABLE_SWAGGER=false`. A local HTTP staging clone may explicitly set `SESSION_COOKIE_SECURE=false` and `ENABLE_SWAGGER=true`; this is an explicit staging exception and is not the production default. Authentication, central table permissions, attachment path guards, and audit/trash behavior remain enabled.

Nginx does not serve `/attachments`, `/storage`, or `/data` as files. Downloads remain `GET /api/attachments/:id/download` and are authorized by the API. TLS, CSP hardening, firewall rules, DNS, SSH and LAN rollout remain LAN deployment operations.
