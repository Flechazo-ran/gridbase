#!/usr/bin/env bash
set -euo pipefail

relations_e2e_database="internal_multitable_relations_e2e"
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
export NEXT_DIST_DIR=".next-relations-e2e"
relations_e2e_database_url="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_HOST}:${POSTGRES_PORT}/${relations_e2e_database}?schema=public"
relations_e2e_suffix="$(openssl rand -hex 6)"
export DATABASE_URL="${relations_e2e_database_url}"
export TEST_E2E_DISPOSABLE_DATABASE=true
export SESSION_SECRET="$(openssl rand -hex 32)"
export SESSION_COOKIE_NAME="imt_relations_e2e"
export LOGIN_RATE_LIMIT_MAX=100
export LOGIN_RATE_LIMIT_WINDOW_MS=1000

# Business configuration and participant-list specs are collected by this aggregate before
# their own fixture scripts run. Keep collection side-effect free with unused
# placeholders; the dedicated scripts replace these with disposable credentials.
export BUSINESS_CONFIG_E2E_ADMIN_USERNAME="${BUSINESS_CONFIG_E2E_ADMIN_USERNAME:-business_config_not_run}"
export BUSINESS_CONFIG_E2E_ADMIN_PASSWORD="${BUSINESS_CONFIG_E2E_ADMIN_PASSWORD:-business_config_not_run}"
export PARTICIPANT_E2E_ADMIN_USERNAME="${PARTICIPANT_E2E_ADMIN_USERNAME:-participant_not_run}"
export PARTICIPANT_E2E_ADMIN_PASSWORD="${PARTICIPANT_E2E_ADMIN_PASSWORD:-participant_not_run}"

export AUTH_E2E_NORMAL_USERNAME="auth_e2e_normal_${relations_e2e_suffix}"
export AUTH_E2E_NORMAL_PASSWORD="Normal-$(openssl rand -hex 16)"
export AUTH_E2E_FORCED_USERNAME="auth_e2e_forced_${relations_e2e_suffix}"
export AUTH_E2E_FORCED_PASSWORD="Current-$(openssl rand -hex 16)"
export AUTH_E2E_CHANGED_PASSWORD="Changed-$(openssl rand -hex 16)"
export ADMIN_E2E_ADMIN_USERNAME="admin_e2e_admin_${relations_e2e_suffix}"
export ADMIN_E2E_ADMIN_PASSWORD="Admin-$(openssl rand -hex 16)"
export ADMIN_E2E_CREATED_USERNAME="admin_e2e_user_${relations_e2e_suffix}"
export ADMIN_E2E_CREATED_DISPLAY_NAME="User administration E2E 用户"
export ADMIN_E2E_UPDATED_DISPLAY_NAME="User administration E2E 已更新"
export ADMIN_E2E_TEMP_PASSWORD="Temporary-$(openssl rand -hex 16)"
export ADMIN_E2E_CHANGED_PASSWORD="Changed-$(openssl rand -hex 16)"
export ADMIN_E2E_RESET_PASSWORD="Reset-$(openssl rand -hex 16)"
export ADMIN_E2E_TABLE_A_NAME="admin_e2e_table_a_${relations_e2e_suffix}"
export ADMIN_E2E_TABLE_B_NAME="admin_e2e_table_b_${relations_e2e_suffix}"
export TABLES_FIELDS_E2E_ADMIN_USERNAME="tables_fields_e2e_admin_${relations_e2e_suffix}"
export TABLES_FIELDS_E2E_ADMIN_PASSWORD="Admin-$(openssl rand -hex 16)"
export TABLES_FIELDS_E2E_USERNAME="tables_fields_e2e_user_${relations_e2e_suffix}"
export TABLES_FIELDS_E2E_DISPLAY_NAME="Tables and fields E2E 用户"
export TABLES_FIELDS_E2E_TEMP_PASSWORD="Temporary-$(openssl rand -hex 16)"
export TABLES_FIELDS_E2E_CHANGED_PASSWORD="Changed-$(openssl rand -hex 16)"
export TABLES_FIELDS_E2E_TABLE_NAME="Tables and fields E2E Table ${relations_e2e_suffix}"
export RECORDS_E2E_ADMIN_USERNAME="records_e2e_admin_${relations_e2e_suffix}"
export RECORDS_E2E_ADMIN_PASSWORD="Admin-$(openssl rand -hex 16)"
export RECORDS_E2E_EDIT_USERNAME="records_e2e_edit_${relations_e2e_suffix}"
export RECORDS_E2E_VIEW_USERNAME="records_e2e_view_${relations_e2e_suffix}"
export RECORDS_E2E_MANAGE_USERNAME="records_e2e_manage_${relations_e2e_suffix}"
export RECORDS_E2E_USER_PASSWORD="User-$(openssl rand -hex 16)"
export RECORDS_E2E_TABLE_NAME="Records E2E Table ${relations_e2e_suffix}"
export GRID_E2E_ADMIN_USERNAME="grid_e2e_admin_${relations_e2e_suffix}"
export GRID_E2E_ADMIN_PASSWORD="Admin-$(openssl rand -hex 16)"
export GRID_E2E_VIEW_USERNAME="grid_e2e_view_${relations_e2e_suffix}"
export GRID_E2E_EDIT_USERNAME="grid_e2e_edit_${relations_e2e_suffix}"
export GRID_E2E_MANAGE_USERNAME="grid_e2e_manage_${relations_e2e_suffix}"
export GRID_E2E_USER_PASSWORD="User-$(openssl rand -hex 16)"
export GRID_E2E_TABLE_NAME="Data grid E2E Grid ${relations_e2e_suffix}"
export GRID_E2E_NONE_TABLE_NAME="Data grid Hidden ${relations_e2e_suffix}"
export RELATIONS_E2E_ADMIN_USERNAME="relations_e2e_admin_${relations_e2e_suffix}"
export RELATIONS_E2E_ADMIN_PASSWORD="Admin-$(openssl rand -hex 16)"
export RELATIONS_E2E_EDIT_USERNAME="relations_e2e_edit_${relations_e2e_suffix}"
export RELATIONS_E2E_USER_PASSWORD="User-$(openssl rand -hex 16)"
export RELATIONS_E2E_SOURCE_TABLE_NAME="Relations Source ${relations_e2e_suffix}"
export RELATIONS_E2E_TARGET_TABLE_NAME="Relations Target ${relations_e2e_suffix}"
export VIEWS_E2E_ADMIN_USERNAME="views_e2e_admin_${relations_e2e_suffix}"
export VIEWS_E2E_ADMIN_PASSWORD="Admin-$(openssl rand -hex 16)"
export VIEWS_E2E_VIEW_USERNAME="views_e2e_view_${relations_e2e_suffix}"
export VIEWS_E2E_USER_PASSWORD="User-$(openssl rand -hex 16)"
export VIEWS_E2E_CHANGED_PASSWORD="Changed-$(openssl rand -hex 16)"
export VIEWS_E2E_TABLE_NAME="Views View Table ${relations_e2e_suffix}"
export FORMULAS_E2E_USER_USERNAME="formulas_formula_user_${relations_e2e_suffix}"
export FORMULAS_E2E_USER_PASSWORD="User-$(openssl rand -hex 16)"
export FORMULAS_E2E_CHANGED_PASSWORD="Changed-$(openssl rand -hex 16)"
export FORMULAS_E2E_TABLE_NAME="Formulas Formula Table ${relations_e2e_suffix}"

drop_database() {
  docker exec internal-multitable-postgres-dev psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres -c "DROP DATABASE IF EXISTS ${relations_e2e_database} WITH (FORCE);" >/dev/null
}
cleanup() {
  drop_database
  rm -rf apps/web/.next-relations-e2e
}
trap cleanup EXIT
drop_database
docker exec internal-multitable-postgres-dev psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres -c "CREATE DATABASE ${relations_e2e_database};" >/dev/null
pnpm --filter @internal-multitable/api db:deploy
# Business surfaces business convergence is exercised later by its dedicated disposable database fixture.
pnpm exec playwright test --grep-invert "Computed fields|Import and export|Attachments|Trash and audit|Business configuration|Member permissions|Participant lists|Business surfaces" "$@"
