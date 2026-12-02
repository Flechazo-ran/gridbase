-- Phase 09 data migration: every active table needs one active public grid View.
-- The NOT EXISTS condition makes the backfill idempotent and preserves tables
-- that have already received a View through newer application code.
INSERT INTO "views" (
  "table_id",
  "name",
  "type",
  "position",
  "config",
  "created_by"
)
SELECT
  table_row."id",
  '全部记录',
  'grid',
  0,
  '{"filterConjunction":"all","hiddenFieldIds":[],"fieldOrder":[],"columnWidths":{},"frozenFieldIds":[]}'::jsonb,
  table_row."created_by"
FROM "data_tables" AS table_row
WHERE table_row."deleted_at" IS NULL
  AND NOT EXISTS (
    SELECT 1
    FROM "views" AS view_row
    WHERE view_row."table_id" = table_row."id"
      AND view_row."deleted_at" IS NULL
  );
