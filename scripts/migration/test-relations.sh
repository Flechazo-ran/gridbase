#!/usr/bin/env bash
set -euo pipefail

relations_database="internal_multitable_relations_test"
set -a
source .env
set +a
relations_database_url="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_HOST}:${POSTGRES_PORT}/${relations_database}?schema=public"
cleanup() {
  docker exec internal-multitable-postgres-dev psql -U "${POSTGRES_USER}" -d postgres -c "DROP DATABASE IF EXISTS ${relations_database} WITH (FORCE);" >/dev/null
}
trap cleanup EXIT
cleanup
docker exec internal-multitable-postgres-dev psql -U "${POSTGRES_USER}" -d postgres -c "CREATE DATABASE ${relations_database};" >/dev/null
export DATABASE_URL="${relations_database_url}"
export NODE_ENV=test
export SESSION_SECRET="$(openssl rand -hex 32)"
export SESSION_COOKIE_NAME="imt_relations_test"
export SESSION_TTL_HOURS=12
export PASSWORD_MIN_LENGTH=10
export LOGIN_RATE_LIMIT_MAX=100
export LOGIN_RATE_LIMIT_WINDOW_MS=1000
pnpm --filter @internal-multitable/api db:deploy
pnpm --filter @internal-multitable/api db:seed
pnpm --filter @internal-multitable/api exec jest --config jest.integration.config.cjs --runInBand test/integration/relations.integration.spec.ts
