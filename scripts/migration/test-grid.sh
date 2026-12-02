#!/usr/bin/env bash
set -euo pipefail

grid_database="gridbase_grid_test"

set -a
source .env
set +a

grid_database_url="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_HOST}:${POSTGRES_PORT}/${grid_database}?schema=public"

cleanup() {
  docker exec gridbase-postgres-dev \
    psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres \
    -c "DROP DATABASE IF EXISTS ${grid_database} WITH (FORCE);" >/dev/null
}

trap cleanup EXIT
cleanup

docker exec gridbase-postgres-dev \
  psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres \
  -c "CREATE DATABASE ${grid_database};" >/dev/null

export DATABASE_URL="${grid_database_url}"
export NODE_ENV=test
export SESSION_SECRET="$(openssl rand -hex 32)"
export SESSION_COOKIE_NAME="imt_grid_test"
export SESSION_TTL_HOURS=12
export PASSWORD_MIN_LENGTH=10
export LOGIN_RATE_LIMIT_MAX=100
export LOGIN_RATE_LIMIT_WINDOW_MS=1000

pnpm --filter @gridbase/api db:deploy
pnpm --filter @gridbase/api db:seed
pnpm --filter @gridbase/api test:grid:integration
