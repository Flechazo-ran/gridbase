-- Preserve existing field and view references while correcting legacy metadata.
UPDATE "data_fields" AS field
SET
  "field_type" = 'number',
  "config" = '{"precision": 0}'::jsonb
FROM "data_tables" AS table_row
WHERE field."table_id" = table_row."id"
  AND table_row."name" = '合同管理表'
  AND table_row."deleted_at" IS NULL
  AND field."name" = '合同数量'
  AND field."deleted_at" IS NULL
  AND field."field_type" = 'currency';
