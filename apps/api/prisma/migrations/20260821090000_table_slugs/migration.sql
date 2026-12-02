-- Keep UUIDs as the internal table primary keys and add a stable user-facing URL key.
ALTER TABLE "data_tables" ADD COLUMN "slug" VARCHAR(120);

-- Business table URLs are deterministic and readable. Other existing tables get
-- an opaque, collision-free fallback because their names are not part of the
-- fixed business URL contract.
UPDATE "data_tables"
SET "slug" = CASE
  WHEN "deleted_at" IS NULL AND "name" = '客户合同信息总表' THEN 'customer-contract'
  WHEN "deleted_at" IS NULL AND "name" = '客户管理表' THEN 'customer'
  WHEN "deleted_at" IS NULL AND "name" = '合同管理表' THEN 'standard'
  WHEN "deleted_at" IS NULL AND "name" = '标准库' THEN 'standard-library'
  WHEN "deleted_at" IS NULL AND "name" = '单位信息库' THEN 'organization-library'
  WHEN "deleted_at" IS NULL AND "name" = '参编名单导入表' THEN 'participant-import'
  ELSE 'table-' || replace("id"::text, '-', '')
END
WHERE "slug" IS NULL;

ALTER TABLE "data_tables" ALTER COLUMN "slug" SET DEFAULT 'table-' || replace(gen_random_uuid()::text, '-', '');
ALTER TABLE "data_tables" ALTER COLUMN "slug" SET NOT NULL;
CREATE UNIQUE INDEX "data_tables_slug_key" ON "data_tables"("slug");
