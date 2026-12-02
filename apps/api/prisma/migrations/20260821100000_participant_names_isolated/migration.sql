-- A participant name belongs to a standard-list version. It is not a customer-unit record.
ALTER TABLE "participant_list_members"
  ADD COLUMN IF NOT EXISTS "participant_name" TEXT,
  ADD COLUMN IF NOT EXISTS "participant_key" TEXT;

UPDATE "participant_list_members" member
SET "participant_name" = COALESCE(
  (
    SELECT NULLIF(BTRIM(unit_record.data ->> unit_table.primary_field_id::text), '')
    FROM "records" unit_record
    JOIN "data_tables" unit_table ON unit_table.id = unit_record.table_id
    WHERE unit_record.id = member.unit_id
      AND unit_table.name = '单位信息库'
    LIMIT 1
  ),
  '历史参编单位 ' || LEFT(member.id::text, 8)
 )
WHERE member."participant_name" IS NULL
   OR BTRIM(member."participant_name") = '';

UPDATE "participant_list_members"
SET "participant_key" = LOWER(REGEXP_REPLACE(REPLACE("participant_name", '　', ' '), '[[:space:]]+', '', 'g'));

ALTER TABLE "participant_list_members"
  DROP CONSTRAINT IF EXISTS "participant_list_members_unit_fkey";

DROP INDEX IF EXISTS "participant_list_members_unit_idx";
ALTER TABLE "participant_list_members"
  DROP CONSTRAINT IF EXISTS "participant_list_members_version_unit_key";
DROP INDEX IF EXISTS "participant_list_members_version_unit_key";

ALTER TABLE "participant_list_members"
  ALTER COLUMN "participant_name" SET NOT NULL,
  ALTER COLUMN "participant_key" SET NOT NULL,
  DROP COLUMN IF EXISTS "unit_id";

CREATE INDEX IF NOT EXISTS "participant_list_members_version_key_idx"
  ON "participant_list_members" ("version_id", "participant_key");

-- The former relation was only a projection of participant lists. The member snapshot above
-- preserves every historical/current list before this projection is retired.
WITH participant_fields AS (
  SELECT field.id
  FROM "data_fields" field
  JOIN "data_tables" standard_table ON standard_table.id = field.table_id
  WHERE standard_table.name = '标准库'
    AND standard_table.deleted_at IS NULL
    AND field.name = '参编单位'
    AND field.deleted_at IS NULL
)
UPDATE "record_relations" relation
SET "deleted_at" = CURRENT_TIMESTAMP
WHERE relation.source_field_id IN (SELECT id FROM participant_fields)
  AND relation.deleted_at IS NULL;

UPDATE "data_fields"
SET "field_type" = 'long_text',
    "readonly" = TRUE,
    "config" = '{}'::jsonb,
    "updated_at" = CURRENT_TIMESTAMP
WHERE id IN (
  SELECT field.id
  FROM "data_fields" field
  JOIN "data_tables" standard_table ON standard_table.id = field.table_id
  WHERE standard_table.name = '标准库'
    AND standard_table.deleted_at IS NULL
    AND field.name = '参编单位'
    AND field.deleted_at IS NULL
);

UPDATE "data_tables"
SET "description" = '仅保存签合同客户单位的客户信息库',
    "updated_at" = CURRENT_TIMESTAMP
WHERE "name" = '单位信息库' AND "deleted_at" IS NULL;
