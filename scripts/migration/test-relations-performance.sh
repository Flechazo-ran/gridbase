#!/usr/bin/env bash
set -euo pipefail

relations_perf_database="internal_multitable_relations_relations_perf"
set -a
source .env
set +a
relations_perf_database_url="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_HOST}:${POSTGRES_PORT}/${relations_perf_database}?schema=public"

cleanup() {
  docker exec internal-multitable-postgres-dev \
    psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres \
    -c "DROP DATABASE IF EXISTS ${relations_perf_database} WITH (FORCE);" >/dev/null
}

trap cleanup EXIT
cleanup
docker exec internal-multitable-postgres-dev \
  psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres \
  -c "CREATE DATABASE ${relations_perf_database};" >/dev/null

export DATABASE_URL="${relations_perf_database_url}"
export NODE_ENV=test
export SESSION_SECRET="$(openssl rand -hex 32)"
export SESSION_COOKIE_NAME="imt_relations_relations_perf"
export LOGIN_RATE_LIMIT_MAX=100
export LOGIN_RATE_LIMIT_WINDOW_MS=1000

pnpm --filter @internal-multitable/api db:deploy
pnpm --filter @internal-multitable/api db:seed
pnpm --filter @internal-multitable/api exec jest --config jest.integration.config.cjs --runInBand test/integration/relations.performance.integration.spec.ts
