# Internal Multitable Server Operation Guide

This guide is for the direct-port test deployment of Internal Multitable on an internal server. It adds operational scripts only; it does not change business data, database schema, or application behavior.

## 1. System Components

The system consists of three independently managed services:

- **Web**: Next.js browser application. It proxies same-origin `/api` requests to the API service.
- **API**: NestJS application, including API health endpoint at `/api/health`.
- **PostgreSQL**: persistent business database and prerequisite infrastructure service.

The operation scripts start and stop Web and API only. They never start, stop, migrate, delete, or otherwise alter PostgreSQL.

## 2. Test Server Port Plan

The supplied server environment example uses the following ports:

| Component | Port |
| --- | --- |
| Web | 3100 |
| API | 3101 |
| PostgreSQL | 5433 |

The Web application is accessed directly at `http://intranet.example.invalid:3100/login` during this test stage. API access normally goes through the Web application's `/api` proxy; the API port is retained for service health checks and administration. A future Nginx deployment can provide a single ingress port, TLS, and reverse proxying without changing the business application.

## 3. Initial Server Setup

Run these commands from the project root after the code and production dependencies have been installed:

```bash
cp .env.server.example .env.server
# Edit .env.server: replace all placeholder passwords and set the server IP/domain.
set -a
source .env.server
set +a
pnpm build
chmod +x scripts/deployment/*.sh
```

Do not commit `.env.server`. It contains database credentials and the session secret. `DATABASE_URL` must match the PostgreSQL values in the same file; URL-encode special characters in its password portion.

The environment export before `pnpm build` matters because the Web build embeds `API_ORIGIN` in its Next.js rewrite configuration. The host needs `node` (version 22 or newer), `pnpm`, `curl`, `lsof`, and the PostgreSQL client command `pg_isready`. PostgreSQL must be running before the applications are started. The startup scripts require existing build output and deliberately do not build or run migrations automatically.

## 4. Start Order

```text
PostgreSQL
  |
  v
API
  |
  v
Web
```

Use the one-command startup once PostgreSQL is available:

```bash
./scripts/deployment/start_all.sh
```

The command checks PostgreSQL with `pg_isready`, starts API, verifies `http://127.0.0.1:<API_PORT>/api/health`, then starts Web and verifies its `/login` page. It prints the configured public login URL after both services are ready.

## 5. Common Commands

```bash
# Start API and Web in the required order.
./scripts/deployment/start_all.sh

# Stop Web first, then API. PostgreSQL is left running.
./scripts/deployment/stop_all.sh

# Show PID, port, service health, database availability, and login URL.
./scripts/deployment/status.sh
```

To manage one service independently:

```bash
./scripts/deployment/start_api.sh
./scripts/deployment/stop_api.sh

./scripts/deployment/start_web.sh
./scripts/deployment/stop_web.sh
```

Use `DEPLOY_ENV_FILE=/absolute/path/to/.env.server` before any command when the environment file is stored outside the project. `DEPLOY_LOG_DIR` and `DEPLOY_PID_DIR` can likewise relocate runtime files when required by server policy.

## 6. Logs and PID Files

Runtime files are kept outside the source directories:

- API log: `logs/api.log`
- Web log: `logs/web.log`
- API PID: `pids/api.pid`
- Web PID: `pids/web.pid`

Examples:

```bash
tail -f logs/api.log
tail -f logs/web.log
./scripts/deployment/status.sh
```

The directories are created automatically and ignored by Git. A start command rejects an occupied port rather than stopping any existing process. A stop command trusts only a PID whose process has the expected project working directory and service command; it never uses `killall node`, `killall npm`, or a broad process search.

## 7. Troubleshooting

**Database unavailable**

Check the PostgreSQL service first, then confirm `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_DB`, and `POSTGRES_USER` in `.env.server`. The application scripts will not start until `pg_isready` reports that PostgreSQL accepts connections.

**API does not become healthy**

Run `tail -n 100 logs/api.log`. Confirm that `DATABASE_URL`, `SESSION_SECRET`, and `WEB_ORIGIN` are set and that `pnpm build` succeeded. Check `http://127.0.0.1:<API_PORT>/api/health` from the server.

**Web does not start or cannot call the API**

Run `tail -n 100 logs/web.log`. Confirm the Web build exists and `API_ORIGIN` points to the local API service, normally `http://127.0.0.1:3101`. Confirm `WEB_ORIGIN` equals the browser-visible Web URL, such as `http://intranet.example.invalid:3100`.

**A port is already in use**

Run `lsof -nP -iTCP:3100 -sTCP:LISTEN` or replace `3100` with the affected port. Stop or reconfigure only the identified owner. Do not use broad Node or npm termination commands because the server can host unrelated Node services.

**A stale PID file remains after a crash**

Run `./scripts/deployment/status.sh`; it removes PID files only when their process no longer matches the expected project service. If the process is still valid, use the corresponding stop script so it receives a normal `SIGTERM`.

## 8. Deployment Maintenance

For application updates, stop Web and API, update the checked-out code, run `pnpm install --frozen-lockfile` when dependencies changed, then load the server environment and build before starting the services again:

```bash
set -a
source .env.server
set +a
pnpm build
```

Database migration and backup operations remain separate, reviewed procedures; do not add them to `start_all.sh`.
