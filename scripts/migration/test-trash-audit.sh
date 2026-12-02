#!/usr/bin/env bash
set -euo pipefail

trash_audit_database="internal_multitable_trash_audit_test"
trash_audit_storage="$(mktemp -d /tmp/internal_multitable_trash_audit_storage.XXXXXX)"
set -a
source .env
set +a
trash_audit_database_url="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_HOST}:${POSTGRES_PORT}/${trash_audit_database}?schema=public"
cleanup() {
  docker exec internal-multitable-postgres-dev psql -U "${POSTGRES_USER}" -d postgres -c "DROP DATABASE IF EXISTS ${trash_audit_database} WITH (FORCE);" >/dev/null || true
  rm -rf "${trash_audit_storage}"
}
trap cleanup EXIT
cleanup
docker exec internal-multitable-postgres-dev psql -U "${POSTGRES_USER}" -d postgres -c "CREATE DATABASE ${trash_audit_database};" >/dev/null
export DATABASE_URL="${trash_audit_database_url}"
export FILE_STORAGE_ROOT="${trash_audit_storage}"
export NODE_ENV=test
export SESSION_SECRET="$(openssl rand -hex 32)"
export SESSION_COOKIE_NAME="imt_trash_audit_test"
export SESSION_TTL_HOURS=12
export PASSWORD_MIN_LENGTH=10
export LOGIN_RATE_LIMIT_MAX=100
export LOGIN_RATE_LIMIT_WINDOW_MS=1000
pnpm --filter @internal-multitable/api db:deploy
pnpm --filter @internal-multitable/api db:seed
pnpm --filter @internal-multitable/api test:trash-audit
