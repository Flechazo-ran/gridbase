-- Phase 24 turns missing grants into absence of a row, not a stored `none`
-- permission. Existing `none` rows never granted access and are safe to remove.
DELETE FROM "table_permissions" WHERE "permission" = 'none';

ALTER TABLE "table_permissions"
  DROP CONSTRAINT "table_permissions_permission_check";

ALTER TABLE "table_permissions"
  ADD CONSTRAINT "table_permissions_permission_check"
  CHECK ("permission" IN ('view', 'edit', 'manage'));

-- Keep the compatibility column for rolling deployments, but retire its
-- behavior. New and existing users no longer enter a forced-password flow.
UPDATE "users" SET "must_change_password" = false
WHERE "must_change_password" = true;

ALTER TABLE "users"
  ALTER COLUMN "must_change_password" SET DEFAULT false;

-- Personal layout/query settings are private to one user and one business
-- page. They never create a second business-data fact source.
CREATE TABLE "personal_views" (
  "user_id" UUID NOT NULL,
  "table_id" UUID NOT NULL,
  "definition" JSONB NOT NULL DEFAULT '{}',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "personal_views_pkey" PRIMARY KEY ("user_id", "table_id"),
  CONSTRAINT "personal_views_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE,
  CONSTRAINT "personal_views_table_id_fkey" FOREIGN KEY ("table_id") REFERENCES "data_tables"("id") ON DELETE CASCADE
);

CREATE INDEX "personal_views_table_id_idx" ON "personal_views"("table_id");
