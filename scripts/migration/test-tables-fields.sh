#!/usr/bin/env bash
set -euo pipefail

tables_fields_database="internal_multitable_tables_fields_test"

set -a
source .env
set +a

tables_fields_database_url="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_HOST}:${POSTGRES_PORT}/${tables_fields_database}?schema=public"

cleanup() {
  docker exec internal-multitable-postgres-dev psql \
    -U "${POSTGRES_USER}" \
    -d postgres \
    -c "DROP DATABASE IF EXISTS ${tables_fields_database} WITH (FORCE);" >/dev/null
}

trap cleanup EXIT
cleanup

docker exec internal-multitable-postgres-dev psql \
  -U "${POSTGRES_USER}" \
  -d postgres \
  -c "CREATE DATABASE ${tables_fields_database};" >/dev/null

export DATABASE_URL="${tables_fields_database_url}"
export SESSION_SECRET="$(openssl rand -hex 32)"
export SESSION_COOKIE_NAME="imt_tables_fields_test"
export SESSION_TTL_HOURS=12
export PASSWORD_MIN_LENGTH=10
export LOGIN_RATE_LIMIT_MAX=100
export LOGIN_RATE_LIMIT_WINDOW_MS=1000

pnpm --filter @internal-multitable/api db:deploy
pnpm --filter @internal-multitable/api db:seed
pnpm --filter @internal-multitable/api test:structure:integration
