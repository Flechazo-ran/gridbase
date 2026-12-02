#!/usr/bin/env bash
set -euo pipefail

permissions3_database="internal_multitable_permissions3_test"

set -a
source .env
set +a

permissions3_database_url="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_HOST}:${POSTGRES_PORT}/${permissions3_database}?schema=public"

cleanup() {
  docker exec internal-multitable-postgres-dev \
    psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres \
    -c "DROP DATABASE IF EXISTS ${permissions3_database} WITH (FORCE);" >/dev/null
}

trap cleanup EXIT
cleanup

docker exec internal-multitable-postgres-dev \
  psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres \
  -c "CREATE DATABASE ${permissions3_database};" >/dev/null

export DATABASE_URL="${permissions3_database_url}"
export NODE_ENV=test
export SESSION_SECRET="$(openssl rand -hex 32)"
export SESSION_COOKIE_NAME=imt_permissions3_session
export SESSION_COOKIE_SECURE=false
export SESSION_TTL_HOURS=12
export PASSWORD_MIN_LENGTH=10
export LOGIN_RATE_LIMIT_MAX=100

pnpm db:deploy
pnpm --filter @internal-multitable/api db:seed
pnpm --filter @internal-multitable/api db:seed
pnpm --filter @internal-multitable/api test:admin-bootstrap:integration
