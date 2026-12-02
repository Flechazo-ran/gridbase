#!/usr/bin/env bash
set -euo pipefail

formulas_e2e_database="internal_multitable_formulas_e2e"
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
if [[ -z "${test_e2e_api_port}" ]]; then test_e2e_api_port="3011"; fi
if [[ -z "${test_e2e_web_port}" ]]; then test_e2e_web_port="3010"; fi
export API_PORT="${test_e2e_api_port}"
export WEB_PORT="${test_e2e_web_port}"
export API_ORIGIN="http://localhost:${API_PORT}"
export WEB_ORIGIN="http://localhost:${WEB_PORT}"
formulas_e2e_database_url="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_HOST}:${POSTGRES_PORT}/${formulas_e2e_database}?schema=public"
formulas_e2e_suffix="$(openssl rand -hex 6)"
export DATABASE_URL="${formulas_e2e_database_url}"
export TEST_E2E_DISPOSABLE_DATABASE=true
export SESSION_SECRET="$(openssl rand -hex 32)"
export SESSION_COOKIE_NAME="imt_formulas_e2e"
export LOGIN_RATE_LIMIT_MAX=100
export LOGIN_RATE_LIMIT_WINDOW_MS=1000
export AUTH_E2E_NORMAL_USERNAME="auth_normal_${formulas_e2e_suffix}"
export AUTH_E2E_NORMAL_PASSWORD="Normal-$(openssl rand -hex 16)"
export AUTH_E2E_FORCED_USERNAME="auth_forced_${formulas_e2e_suffix}"
export AUTH_E2E_FORCED_PASSWORD="Current-$(openssl rand -hex 16)"
export ADMIN_E2E_ADMIN_USERNAME="admin_admin_${formulas_e2e_suffix}"
export ADMIN_E2E_ADMIN_PASSWORD="Admin-$(openssl rand -hex 16)"
export ADMIN_E2E_CREATED_USERNAME="admin_user_${formulas_e2e_suffix}"
export ADMIN_E2E_TABLE_A_NAME="admin_a_${formulas_e2e_suffix}"
export ADMIN_E2E_TABLE_B_NAME="admin_b_${formulas_e2e_suffix}"
export TABLES_FIELDS_E2E_ADMIN_USERNAME="tables_fields_admin_${formulas_e2e_suffix}"
export TABLES_FIELDS_E2E_ADMIN_PASSWORD="Admin-$(openssl rand -hex 16)"
export TABLES_FIELDS_E2E_USERNAME="tables_fields_user_${formulas_e2e_suffix}"
export TABLES_FIELDS_E2E_TABLE_NAME="tables_fields_table_${formulas_e2e_suffix}"
export VIEWS_E2E_ADMIN_USERNAME="formulas_admin_${formulas_e2e_suffix}"
export VIEWS_E2E_ADMIN_PASSWORD="Admin-$(openssl rand -hex 16)"
export VIEWS_E2E_VIEW_USERNAME="formulas_user_${formulas_e2e_suffix}"
export VIEWS_E2E_USER_PASSWORD="User-$(openssl rand -hex 16)"
export VIEWS_E2E_CHANGED_PASSWORD="Changed-$(openssl rand -hex 16)"
export VIEWS_E2E_TABLE_NAME="Formulas Formula Table ${formulas_e2e_suffix}"
export FORMULAS_E2E_USER_USERNAME="formulas_formula_user_${formulas_e2e_suffix}"
export FORMULAS_E2E_USER_PASSWORD="User-$(openssl rand -hex 16)"
export FORMULAS_E2E_CHANGED_PASSWORD="Changed-$(openssl rand -hex 16)"
export FORMULAS_E2E_TABLE_NAME="Formulas Formula Table ${formulas_e2e_suffix}"

drop_database() {
  docker exec internal-multitable-postgres-dev psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres -c "DROP DATABASE IF EXISTS ${formulas_e2e_database} WITH (FORCE);" >/dev/null
}
cleanup() {
  drop_database
}
trap cleanup EXIT
drop_database
docker exec internal-multitable-postgres-dev psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres -c "CREATE DATABASE ${formulas_e2e_database};" >/dev/null
pnpm --filter @internal-multitable/api db:deploy
pnpm exec playwright test tests/e2e/formulas.spec.ts
