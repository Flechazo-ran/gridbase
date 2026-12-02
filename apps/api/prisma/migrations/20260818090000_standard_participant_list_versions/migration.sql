CREATE TABLE "participant_list_versions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "standard_id" UUID NOT NULL,
  "version" INTEGER NOT NULL,
  "is_current" BOOLEAN NOT NULL DEFAULT FALSE,
  "source_type" VARCHAR(20) NOT NULL,
  "raw_text" TEXT,
  "imported_by" UUID,
  "imported_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "participant_list_versions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "participant_list_versions_standard_fkey" FOREIGN KEY ("standard_id") REFERENCES "records"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "participant_list_versions_imported_by_fkey" FOREIGN KEY ("imported_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "participant_list_versions_standard_version_key" UNIQUE ("standard_id", "version")
);

CREATE TABLE "participant_list_members" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "version_id" UUID NOT NULL,
  "unit_id" UUID NOT NULL,
  "original_order" INTEGER,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "participant_list_members_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "participant_list_members_version_fkey" FOREIGN KEY ("version_id") REFERENCES "participant_list_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "participant_list_members_unit_fkey" FOREIGN KEY ("unit_id") REFERENCES "records"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "participant_list_members_version_unit_key" UNIQUE ("version_id", "unit_id"),
  CONSTRAINT "participant_list_members_version_order_key" UNIQUE ("version_id", "original_order")
);

CREATE UNIQUE INDEX "participant_list_versions_one_current_per_standard_key"
ON "participant_list_versions" ("standard_id") WHERE "is_current" = TRUE;
CREATE INDEX "participant_list_versions_standard_current_idx" ON "participant_list_versions" ("standard_id", "is_current");
CREATE INDEX "participant_list_versions_imported_by_idx" ON "participant_list_versions" ("imported_by");
CREATE INDEX "participant_list_members_unit_idx" ON "participant_list_members" ("unit_id");

-- Preserve legacy members as the current V1 without inventing an original order.
WITH participant_fields AS (
  SELECT f.id FROM "data_fields" f JOIN "data_tables" t ON t.id = f.table_id
  WHERE t.name = '标准库' AND t.deleted_at IS NULL AND f.name = '参编单位' AND f.deleted_at IS NULL
), legacy_standards AS (
  SELECT DISTINCT rr.source_record_id AS standard_id
  FROM "record_relations" rr
  JOIN participant_fields pf ON pf.id = rr.source_field_id
  JOIN "records" s ON s.id = rr.source_record_id AND s.deleted_at IS NULL
  JOIN "records" u ON u.id = rr.target_record_id AND u.deleted_at IS NULL
  WHERE rr.deleted_at IS NULL
)
INSERT INTO "participant_list_versions" ("standard_id", "version", "is_current", "source_type", "raw_text", "imported_by", "imported_at")
SELECT ls.standard_id, 1, TRUE, 'legacy', NULL, s.updated_by, CURRENT_TIMESTAMP
FROM legacy_standards ls JOIN "records" s ON s.id = ls.standard_id
ON CONFLICT ("standard_id", "version") DO NOTHING;

WITH participant_fields AS (
  SELECT f.id FROM "data_fields" f JOIN "data_tables" t ON t.id = f.table_id
  WHERE t.name = '标准库' AND t.deleted_at IS NULL AND f.name = '参编单位' AND f.deleted_at IS NULL
)
INSERT INTO "participant_list_members" ("version_id", "unit_id", "original_order")
SELECT v.id, rr.target_record_id, NULL
FROM "participant_list_versions" v
JOIN "record_relations" rr ON rr.source_record_id = v.standard_id AND rr.deleted_at IS NULL
JOIN participant_fields pf ON pf.id = rr.source_field_id
WHERE v.version = 1 AND v.source_type = 'legacy'
ON CONFLICT ("version_id", "unit_id") DO NOTHING;

-- Keep the stable internal table identifier; evolve only its derived schema and description.
DO $$
DECLARE
  management_table_id UUID;
  standards_table_id UUID;
  next_position INTEGER;
  status_field_id UUID;
BEGIN
  SELECT id INTO management_table_id FROM "data_tables" WHERE name = '合同管理表' AND deleted_at IS NULL LIMIT 1;
  SELECT id INTO standards_table_id FROM "data_tables" WHERE name = '标准库' AND deleted_at IS NULL LIMIT 1;
  IF management_table_id IS NULL THEN RETURN; END IF;

  SELECT COALESCE(MAX(position), -1) + 1 INTO next_position FROM "data_fields" WHERE table_id = management_table_id AND deleted_at IS NULL;
  IF NOT EXISTS (SELECT 1 FROM "data_fields" WHERE table_id = management_table_id AND name = '原始参编顺序' AND deleted_at IS NULL) THEN
    INSERT INTO "data_fields" (id, table_id, name, field_type, position, required, readonly, unique_value, config)
    VALUES (gen_random_uuid(), management_table_id, '原始参编顺序', 'number', next_position, FALSE, TRUE, FALSE, '{"precision":0}'::jsonb);
    next_position := next_position + 1;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "data_fields" WHERE table_id = management_table_id AND name = '合同数量' AND deleted_at IS NULL) THEN
    INSERT INTO "data_fields" (id, table_id, name, field_type, position, required, readonly, unique_value, config)
    VALUES (gen_random_uuid(), management_table_id, '合同数量', 'number', next_position, FALSE, TRUE, FALSE, '{"precision":0}'::jsonb);
  END IF;

  UPDATE "data_tables" SET description = '标准管理表：一个标准与一个单位一行，正式参编名单和合同事实动态合并；客户合同信息总表仍是唯一合同事实源', updated_at = CURRENT_TIMESTAMP
  WHERE id = management_table_id;
  UPDATE "data_fields" SET position = CASE name
    WHEN '标准名称' THEN 0 WHEN '原始参编顺序' THEN 1 WHEN '客户单位' THEN 2
    WHEN '参编状态' THEN 3 WHEN '合同数量' THEN 4 WHEN '合同金额' THEN 5
    WHEN '已支付金额' THEN 6 WHEN '未支付金额' THEN 7 WHEN '签订时间' THEN 8
    WHEN '附件' THEN 9 WHEN '备注' THEN 10 ELSE position + 20 END,
    updated_at = CURRENT_TIMESTAMP
  WHERE table_id = management_table_id AND deleted_at IS NULL;

  SELECT id INTO status_field_id FROM "data_fields" WHERE table_id = management_table_id AND name = '参编状态' AND deleted_at IS NULL LIMIT 1;
  IF status_field_id IS NOT NULL THEN
    UPDATE "field_options" SET label = '已参编已签合同' WHERE field_id = status_field_id AND label = '已签合同且已参编' AND deleted_at IS NULL;
    IF NOT EXISTS (SELECT 1 FROM "field_options" WHERE field_id = status_field_id AND label = '已参编未签合同' AND deleted_at IS NULL) THEN
      INSERT INTO "field_options" (id, field_id, label, color, position) VALUES (gen_random_uuid(), status_field_id, '已参编未签合同', 'gold', 2);
    END IF;
  END IF;

  IF standards_table_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "data_fields" WHERE table_id = standards_table_id AND name = '名单外合同单位数' AND deleted_at IS NULL) THEN
    SELECT COALESCE(MAX(position), -1) + 1 INTO next_position FROM "data_fields" WHERE table_id = standards_table_id AND deleted_at IS NULL;
    INSERT INTO "data_fields" (id, table_id, name, field_type, position, required, readonly, unique_value, config)
    VALUES (gen_random_uuid(), standards_table_id, '名单外合同单位数', 'number', next_position, FALSE, TRUE, FALSE, '{"precision":0}'::jsonb);
  END IF;
END $$;
