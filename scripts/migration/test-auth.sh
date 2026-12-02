#!/usr/bin/env bash
set -euo pipefail

auth_database="internal_multitable_auth_test"

set -a
source .env
set +a

auth_database_url="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_HOST}:${POSTGRES_PORT}/${auth_database}?schema=public"
auth_session_secret="$(openssl rand -hex 32)"
cleanup() {
  docker exec internal-multitable-postgres-dev \
    psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres \
    -c "DROP DATABASE IF EXISTS ${auth_database} WITH (FORCE);" >/dev/null
}

trap cleanup EXIT
cleanup

docker exec internal-multitable-postgres-dev \
  psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres \
  -c "CREATE DATABASE ${auth_database};" >/dev/null

export DATABASE_URL="${auth_database_url}"
export NODE_ENV=test
export SESSION_SECRET="${auth_session_secret}"
export SESSION_COOKIE_NAME=imt_session
export SESSION_TTL_HOURS=12
export PASSWORD_MIN_LENGTH=10

pnpm db:deploy
pnpm db:seed
pnpm db:seed
pnpm --filter @internal-multitable/api test:auth:integration
