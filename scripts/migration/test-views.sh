#!/usr/bin/env bash
set -euo pipefail

views_database="internal_multitable_views_test"
set -a
source .env
set +a
views_database_url="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_HOST}:${POSTGRES_PORT}/${views_database}?schema=public"
cleanup() {
  docker exec internal-multitable-postgres-dev psql -U "${POSTGRES_USER}" -d postgres -c "DROP DATABASE IF EXISTS ${views_database} WITH (FORCE);" >/dev/null
}
trap cleanup EXIT
cleanup
docker exec internal-multitable-postgres-dev psql -U "${POSTGRES_USER}" -d postgres -c "CREATE DATABASE ${views_database};" >/dev/null

docker exec -i internal-multitable-postgres-dev psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d "${views_database}" \
  < apps/api/prisma/migrations/20260807083216_phase02_core_schema/migration.sql >/dev/null
docker exec internal-multitable-postgres-dev psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d "${views_database}" -c "
  INSERT INTO users (id, username, display_name, password_hash)
  VALUES ('00000000-0000-4000-8000-000000000901', 'views_backfill_user', 'Views Backfill User', 'disposable');
  INSERT INTO data_tables (id, name, position, created_by, deleted_at) VALUES
    ('00000000-0000-4000-8000-000000000902', 'Backfill Missing', 0, '00000000-0000-4000-8000-000000000901', NULL),
    ('00000000-0000-4000-8000-000000000903', 'Backfill Existing', 1, '00000000-0000-4000-8000-000000000901', NULL),
    ('00000000-0000-4000-8000-000000000904', 'Backfill Deleted', 2, '00000000-0000-4000-8000-000000000901', NOW());
  INSERT INTO views (id, table_id, name, type, position, config, created_by)
  VALUES ('00000000-0000-4000-8000-000000000905', '00000000-0000-4000-8000-000000000903', 'Existing View', 'grid', 0, '{}', '00000000-0000-4000-8000-000000000901');
" >/dev/null
for _ in 1 2; do
  docker exec -i internal-multitable-postgres-dev psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d "${views_database}" \
    < apps/api/prisma/migrations/20260809160000_phase09_default_views_backfill/migration.sql >/dev/null
done
backfill_result="$(docker exec internal-multitable-postgres-dev psql -v ON_ERROR_STOP=1 -At -U "${POSTGRES_USER}" -d "${views_database}" -c "
  SELECT
    (SELECT COUNT(*) FROM views WHERE table_id = '00000000-0000-4000-8000-000000000902' AND deleted_at IS NULL AND name = '全部记录'
      AND config = '{\"filterConjunction\":\"all\",\"hiddenFieldIds\":[],\"fieldOrder\":[],\"columnWidths\":{},\"frozenFieldIds\":[]}'::jsonb),
    (SELECT COUNT(*) FROM views WHERE table_id = '00000000-0000-4000-8000-000000000903' AND deleted_at IS NULL),
    (SELECT COUNT(*) FROM views WHERE table_id = '00000000-0000-4000-8000-000000000904' AND deleted_at IS NULL);
")"
if [[ "${backfill_result}" != "1|1|0" ]]; then
  echo "Views default View backfill verification failed: ${backfill_result}" >&2
  exit 1
fi
echo "Views default View backfill verified (missing=1, existing=1, deleted=0, duplicate=none)."

cleanup
docker exec internal-multitable-postgres-dev psql -U "${POSTGRES_USER}" -d postgres -c "CREATE DATABASE ${views_database};" >/dev/null
export DATABASE_URL="${views_database_url}"
export SESSION_SECRET="$(openssl rand -hex 32)"
export SESSION_COOKIE_NAME="imt_views_test"
export SESSION_TTL_HOURS=12
export PASSWORD_MIN_LENGTH=10
export LOGIN_RATE_LIMIT_MAX=100
export LOGIN_RATE_LIMIT_WINDOW_MS=1000
pnpm --filter @internal-multitable/api db:deploy
pnpm --filter @internal-multitable/api db:seed
pnpm --filter @internal-multitable/api test:views:integration
