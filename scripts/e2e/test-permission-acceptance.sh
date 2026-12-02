#!/usr/bin/env bash
set -euo pipefail

permissions_e2e_database="internal_multitable_permissions_browser_test"
permissions_e2e_api_port="${TEST_E2E_API_PORT:-3091}"
permissions_e2e_web_port="${TEST_E2E_WEB_PORT:-3090}"
permissions_e2e_storage="$(mktemp -d /private/tmp/internal_multitable_permissions_browser_storage.XXXXXX)"
permissions_e2e_suffix="$(openssl rand -hex 6)"

set -a
source .env
set +a

export API_PORT="${permissions_e2e_api_port}"
export WEB_PORT="${permissions_e2e_web_port}"
export API_ORIGIN="http://localhost:${API_PORT}"
export WEB_ORIGIN="http://localhost:${WEB_PORT}"
export TEST_E2E_API_PORT="${API_PORT}"
export TEST_E2E_WEB_PORT="${WEB_PORT}"
export TEST_E2E_API_ORIGIN="${API_ORIGIN}"
export TEST_E2E_WEB_ORIGIN="${WEB_ORIGIN}"
export NEXT_DIST_DIR=".next-permissions-e2e"
export TEST_E2E_SKIP_FIXTURES=true
export TEST_E2E_DISPOSABLE_DATABASE=true
export DATABASE_URL="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_HOST}:${POSTGRES_PORT}/${permissions_e2e_database}?schema=public"
export FILE_STORAGE_ROOT="${permissions_e2e_storage}"
export SESSION_SECRET="$(openssl rand -hex 32)"
export SESSION_COOKIE_NAME="imt_permissions_browser"
export SESSION_COOKIE_SECURE=false
export LOGIN_RATE_LIMIT_MAX=100
export LOGIN_RATE_LIMIT_WINDOW_MS=1000
export PERMISSIONS_E2E_USER_USERNAME="permissions_user_${permissions_e2e_suffix}"
export PERMISSIONS_E2E_USER_PASSWORD="Permission acceptance2-$(openssl rand -hex 16)"
export PERMISSIONS_E2E_TABLE_A_NAME="permissions_table_a_${permissions_e2e_suffix}"
export PERMISSIONS_E2E_TABLE_B_NAME="permissions_table_b_${permissions_e2e_suffix}"

drop_database() {
  docker exec internal-multitable-postgres-dev \
    psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres \
    -c "DROP DATABASE IF EXISTS ${permissions_e2e_database} WITH (FORCE);" >/dev/null
}

cleanup() {
  drop_database
  rm -rf "${permissions_e2e_storage}"
  rm -rf apps/web/.next-permissions-e2e
}

trap cleanup EXIT
drop_database
docker exec internal-multitable-postgres-dev \
  psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres \
  -c "CREATE DATABASE ${permissions_e2e_database};" >/dev/null
pnpm db:deploy
pnpm --filter @internal-multitable/api db:seed
pnpm --filter @internal-multitable/api exec tsx test/e2e/permissions-permission-browser-fixtures.ts
pnpm exec playwright test tests/e2e/permissions-permission-acceptance.spec.ts
