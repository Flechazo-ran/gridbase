#!/usr/bin/env bash
set -euo pipefail

computed_e2e_database="internal_multitable_computed_e2e"
test_e2e_api_origin="${API_ORIGIN:-}"
test_e2e_web_origin="${WEB_ORIGIN:-}"
test_e2e_api_port="${API_PORT:-}"
test_e2e_web_port="${WEB_PORT:-}"
set -a
source .env
set +a
if [[ -n "${test_e2e_api_origin}" ]]; then export API_ORIGIN="${test_e2e_api_origin}"; fi
if [[ -n "${test_e2e_web_origin}" ]]; then export WEB_ORIGIN="${test_e2e_web_origin}"; fi
if [[ -n "${test_e2e_api_port}" ]]; then export API_PORT="${test_e2e_api_port}"; fi
if [[ -n "${test_e2e_web_port}" ]]; then export WEB_PORT="${test_e2e_web_port}"; fi
if [[ -z "${test_e2e_api_port}" ]]; then test_e2e_api_port="3021"; fi
if [[ -z "${test_e2e_web_port}" ]]; then test_e2e_web_port="3020"; fi
export API_PORT="${test_e2e_api_port}"
export WEB_PORT="${test_e2e_web_port}"
export API_ORIGIN="http://localhost:${API_PORT}"
export WEB_ORIGIN="http://localhost:${WEB_PORT}"
export NEXT_DIST_DIR=".next-computed-e2e"
computed_e2e_database_url="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_HOST}:${POSTGRES_PORT}/${computed_e2e_database}?schema=public"
computed_e2e_suffix="$(openssl rand -hex 6)"
export DATABASE_URL="${computed_e2e_database_url}"
export SESSION_SECRET="$(openssl rand -hex 32)"
export SESSION_COOKIE_NAME="imt_computed_e2e"
export LOGIN_RATE_LIMIT_MAX=100
export LOGIN_RATE_LIMIT_WINDOW_MS=1000

export AUTH_E2E_NORMAL_USERNAME="computed_legacy_normal_${computed_e2e_suffix}"
export AUTH_E2E_NORMAL_PASSWORD="Normal-$(openssl rand -hex 16)"
export AUTH_E2E_FORCED_USERNAME="computed_legacy_forced_${computed_e2e_suffix}"
export AUTH_E2E_FORCED_PASSWORD="Current-$(openssl rand -hex 16)"
export ADMIN_E2E_ADMIN_USERNAME="computed_legacy_admin_${computed_e2e_suffix}"
export ADMIN_E2E_ADMIN_PASSWORD="Admin-$(openssl rand -hex 16)"
export ADMIN_E2E_CREATED_USERNAME="computed_legacy_user_${computed_e2e_suffix}"
export ADMIN_E2E_TABLE_A_NAME="computed_legacy_a_${computed_e2e_suffix}"
export ADMIN_E2E_TABLE_B_NAME="computed_legacy_b_${computed_e2e_suffix}"
export TABLES_FIELDS_E2E_ADMIN_USERNAME="computed_legacy_tables_fields_admin_${computed_e2e_suffix}"
export TABLES_FIELDS_E2E_ADMIN_PASSWORD="Admin-$(openssl rand -hex 16)"
export TABLES_FIELDS_E2E_USERNAME="computed_legacy_tables_fields_user_${computed_e2e_suffix}"
export TABLES_FIELDS_E2E_TABLE_NAME="computed_legacy_tables_fields_${computed_e2e_suffix}"
export COMPUTED_E2E_ADMIN_USERNAME="computed_admin_${computed_e2e_suffix}"
export COMPUTED_E2E_ADMIN_PASSWORD="Admin-$(openssl rand -hex 16)"
export COMPUTED_E2E_USER_USERNAME="computed_user_${computed_e2e_suffix}"
export COMPUTED_E2E_USER_PASSWORD="User-$(openssl rand -hex 16)"
export COMPUTED_E2E_CHANGED_PASSWORD="Changed-$(openssl rand -hex 16)"
export COMPUTED_E2E_SOURCE_TABLE_NAME="Computed fields Source ${computed_e2e_suffix}"
export COMPUTED_E2E_TARGET_TABLE_NAME="Computed fields Target ${computed_e2e_suffix}"

drop_database() {
  docker exec internal-multitable-postgres-dev psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres -c "DROP DATABASE IF EXISTS ${computed_e2e_database} WITH (FORCE);" >/dev/null
}

cleanup() {
  pnpm --filter @internal-multitable/api e2e:fixtures cleanup >/dev/null || true
  drop_database
  rm -rf apps/web/.next-computed-e2e
}

trap cleanup EXIT
drop_database
docker exec internal-multitable-postgres-dev psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres -c "CREATE DATABASE ${computed_e2e_database};" >/dev/null
pnpm --filter @internal-multitable/api db:deploy
pnpm exec playwright test tests/e2e/computed.spec.ts
