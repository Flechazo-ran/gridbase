-- PostgreSQL capabilities used by UUID defaults and generic text search.
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "pg_trgm";

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "username" VARCHAR(64) NOT NULL,
    "display_name" VARCHAR(100) NOT NULL,
    "password_hash" TEXT NOT NULL,
    "is_admin" BOOLEAN NOT NULL DEFAULT false,
    "status" VARCHAR(16) NOT NULL DEFAULT 'active',
    "must_change_password" BOOLEAN NOT NULL DEFAULT true,
    "last_login_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "users_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "users_status_check" CHECK ("status" IN ('active', 'disabled'))
);

-- CreateTable
CREATE TABLE "table_permissions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "table_id" UUID NOT NULL,
    "permission" VARCHAR(16) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "table_permissions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "table_permissions_permission_check" CHECK ("permission" IN ('none', 'view', 'edit', 'manage'))
);

-- CreateTable
CREATE TABLE "data_tables" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" VARCHAR(120) NOT NULL,
    "description" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "primary_field_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "data_tables_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "data_fields" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "table_id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "field_type" VARCHAR(30) NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "required" BOOLEAN NOT NULL DEFAULT false,
    "readonly" BOOLEAN NOT NULL DEFAULT false,
    "unique_value" BOOLEAN NOT NULL DEFAULT false,
    "config" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "data_fields_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "data_fields_field_type_check" CHECK ("field_type" IN ('text', 'long_text', 'number', 'currency', 'date', 'checkbox', 'single_select', 'multi_select', 'attachment', 'relation', 'lookup', 'formula', 'rollup')),
    CONSTRAINT "data_fields_config_object_check" CHECK (jsonb_typeof("config") = 'object')
);

-- CreateTable
CREATE TABLE "field_options" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "field_id" UUID NOT NULL,
    "label" VARCHAR(120) NOT NULL,
    "color" VARCHAR(30),
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "field_options_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "records" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "table_id" UUID NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "version" BIGINT NOT NULL DEFAULT 1,
    "created_by" UUID,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "records_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "records_data_object_check" CHECK (jsonb_typeof("data") = 'object'),
    CONSTRAINT "records_version_check" CHECK ("version" >= 1)
);

-- CreateTable
CREATE TABLE "record_relations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "source_record_id" UUID NOT NULL,
    "source_field_id" UUID NOT NULL,
    "target_record_id" UUID NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "record_relations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "views" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "table_id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "type" VARCHAR(20) NOT NULL DEFAULT 'grid',
    "position" INTEGER NOT NULL DEFAULT 0,
    "config" JSONB NOT NULL DEFAULT '{}',
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "views_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "views_type_check" CHECK ("type" = 'grid'),
    CONSTRAINT "views_config_object_check" CHECK (jsonb_typeof("config") = 'object')
);

-- CreateTable
CREATE TABLE "view_filters" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "view_id" UUID NOT NULL,
    "field_id" UUID NOT NULL,
    "operator" VARCHAR(30) NOT NULL,
    "value" JSONB,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "view_filters_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "view_sorts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "view_id" UUID NOT NULL,
    "field_id" UUID NOT NULL,
    "direction" VARCHAR(4) NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "view_sorts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "view_sorts_direction_check" CHECK ("direction" IN ('asc', 'desc'))
);

-- CreateTable
CREATE TABLE "view_groups" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "view_id" UUID NOT NULL,
    "field_id" UUID NOT NULL,
    "direction" VARCHAR(4) NOT NULL DEFAULT 'asc',
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "view_groups_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "view_groups_direction_check" CHECK ("direction" IN ('asc', 'desc'))
);

-- CreateTable
CREATE TABLE "attachments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "original_name" TEXT NOT NULL,
    "stored_name" TEXT NOT NULL,
    "storage_path" TEXT NOT NULL,
    "mime_type" VARCHAR(150),
    "file_size" BIGINT NOT NULL,
    "sha256" CHAR(64),
    "uploaded_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "attachments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "attachments_file_size_check" CHECK ("file_size" >= 0)
);

-- CreateTable
CREATE TABLE "record_attachments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "record_id" UUID NOT NULL,
    "field_id" UUID NOT NULL,
    "attachment_id" UUID NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "record_attachments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" BIGSERIAL NOT NULL,
    "user_id" UUID,
    "table_id" UUID,
    "record_id" UUID,
    "action" VARCHAR(20) NOT NULL,
    "before_data" JSONB,
    "after_data" JSONB,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "ip_address" INET,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "audit_logs_action_check" CHECK ("action" IN ('CREATE', 'UPDATE', 'DELETE', 'RESTORE', 'IMPORT', 'EXPORT')),
    CONSTRAINT "audit_logs_metadata_object_check" CHECK (jsonb_typeof("metadata") = 'object')
);

-- CreateIndex
CREATE INDEX "table_permissions_table_id_idx" ON "table_permissions"("table_id");

-- CreateIndex
CREATE UNIQUE INDEX "table_permissions_user_id_table_id_key" ON "table_permissions"("user_id", "table_id");

-- CreateIndex
CREATE INDEX "data_tables_created_by_idx" ON "data_tables"("created_by");

-- CreateIndex
CREATE INDEX "data_tables_primary_field_id_idx" ON "data_tables"("primary_field_id");

-- CreateIndex
CREATE INDEX "data_fields_table_id_idx" ON "data_fields"("table_id");

-- CreateIndex
CREATE INDEX "field_options_field_id_idx" ON "field_options"("field_id");

-- CreateIndex
CREATE INDEX "records_table_id_idx" ON "records"("table_id");

-- CreateIndex
CREATE INDEX "records_created_by_idx" ON "records"("created_by");

-- CreateIndex
CREATE INDEX "records_updated_by_idx" ON "records"("updated_by");

-- CreateIndex
CREATE INDEX "views_table_id_idx" ON "views"("table_id");

-- CreateIndex
CREATE INDEX "views_created_by_idx" ON "views"("created_by");

-- CreateIndex
CREATE INDEX "view_filters_view_id_idx" ON "view_filters"("view_id");

-- CreateIndex
CREATE INDEX "view_filters_field_id_idx" ON "view_filters"("field_id");

-- CreateIndex
CREATE INDEX "view_sorts_view_id_idx" ON "view_sorts"("view_id");

-- CreateIndex
CREATE INDEX "view_sorts_field_id_idx" ON "view_sorts"("field_id");

-- CreateIndex
CREATE INDEX "view_groups_view_id_idx" ON "view_groups"("view_id");

-- CreateIndex
CREATE INDEX "view_groups_field_id_idx" ON "view_groups"("field_id");

-- CreateIndex
CREATE INDEX "attachments_uploaded_by_idx" ON "attachments"("uploaded_by");

-- CreateIndex
CREATE INDEX "record_attachments_record_id_idx" ON "record_attachments"("record_id");

-- CreateIndex
CREATE INDEX "record_attachments_field_id_idx" ON "record_attachments"("field_id");

-- CreateIndex
CREATE INDEX "record_attachments_attachment_id_idx" ON "record_attachments"("attachment_id");

-- CreateIndex
CREATE INDEX "audit_logs_user_id_idx" ON "audit_logs"("user_id");

-- CreateIndex
CREATE INDEX "audit_logs_table_id_idx" ON "audit_logs"("table_id");

-- CreateIndex
CREATE INDEX "audit_logs_record_id_idx" ON "audit_logs"("record_id");

-- CreateIndex
CREATE INDEX "audit_logs_created_at_idx" ON "audit_logs"("created_at");

-- Active-row uniqueness remains compatible with soft deletion.
CREATE UNIQUE INDEX "users_active_username_lower_uidx"
ON "users" (LOWER("username"))
WHERE "deleted_at" IS NULL;

CREATE UNIQUE INDEX "data_tables_active_name_lower_uidx"
ON "data_tables" (LOWER("name"))
WHERE "deleted_at" IS NULL;

CREATE UNIQUE INDEX "data_fields_active_table_name_lower_uidx"
ON "data_fields" ("table_id", LOWER("name"))
WHERE "deleted_at" IS NULL;

CREATE UNIQUE INDEX "field_options_active_field_label_lower_uidx"
ON "field_options" ("field_id", LOWER("label"))
WHERE "deleted_at" IS NULL;

CREATE UNIQUE INDEX "views_active_table_name_lower_uidx"
ON "views" ("table_id", LOWER("name"))
WHERE "deleted_at" IS NULL;

-- Record access, JSON containment, and generic text search indexes.
CREATE INDEX "records_active_table_created_at_idx"
ON "records" ("table_id", "created_at" DESC)
WHERE "deleted_at" IS NULL;

CREATE INDEX "records_data_gin_idx"
ON "records" USING GIN ("data");

CREATE INDEX "records_data_trgm_idx"
ON "records" USING GIN (("data"::text) gin_trgm_ops);

-- Active relation identity and traversal indexes.
CREATE UNIQUE INDEX "record_relations_active_identity_uidx"
ON "record_relations" ("source_record_id", "source_field_id", "target_record_id")
WHERE "deleted_at" IS NULL;

CREATE INDEX "record_relations_active_source_idx"
ON "record_relations" ("source_record_id", "source_field_id")
WHERE "deleted_at" IS NULL;

CREATE INDEX "record_relations_active_target_idx"
ON "record_relations" ("target_record_id")
WHERE "deleted_at" IS NULL;

-- AddForeignKey
ALTER TABLE "table_permissions" ADD CONSTRAINT "table_permissions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "table_permissions" ADD CONSTRAINT "table_permissions_table_id_fkey" FOREIGN KEY ("table_id") REFERENCES "data_tables"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_tables" ADD CONSTRAINT "data_tables_primary_field_id_fkey" FOREIGN KEY ("primary_field_id") REFERENCES "data_fields"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_tables" ADD CONSTRAINT "data_tables_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_fields" ADD CONSTRAINT "data_fields_table_id_fkey" FOREIGN KEY ("table_id") REFERENCES "data_tables"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "field_options" ADD CONSTRAINT "field_options_field_id_fkey" FOREIGN KEY ("field_id") REFERENCES "data_fields"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "records" ADD CONSTRAINT "records_table_id_fkey" FOREIGN KEY ("table_id") REFERENCES "data_tables"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "records" ADD CONSTRAINT "records_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "records" ADD CONSTRAINT "records_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "record_relations" ADD CONSTRAINT "record_relations_source_record_id_fkey" FOREIGN KEY ("source_record_id") REFERENCES "records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "record_relations" ADD CONSTRAINT "record_relations_source_field_id_fkey" FOREIGN KEY ("source_field_id") REFERENCES "data_fields"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "record_relations" ADD CONSTRAINT "record_relations_target_record_id_fkey" FOREIGN KEY ("target_record_id") REFERENCES "records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "views" ADD CONSTRAINT "views_table_id_fkey" FOREIGN KEY ("table_id") REFERENCES "data_tables"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "views" ADD CONSTRAINT "views_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "view_filters" ADD CONSTRAINT "view_filters_view_id_fkey" FOREIGN KEY ("view_id") REFERENCES "views"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "view_filters" ADD CONSTRAINT "view_filters_field_id_fkey" FOREIGN KEY ("field_id") REFERENCES "data_fields"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "view_sorts" ADD CONSTRAINT "view_sorts_view_id_fkey" FOREIGN KEY ("view_id") REFERENCES "views"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "view_sorts" ADD CONSTRAINT "view_sorts_field_id_fkey" FOREIGN KEY ("field_id") REFERENCES "data_fields"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "view_groups" ADD CONSTRAINT "view_groups_view_id_fkey" FOREIGN KEY ("view_id") REFERENCES "views"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "view_groups" ADD CONSTRAINT "view_groups_field_id_fkey" FOREIGN KEY ("field_id") REFERENCES "data_fields"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_uploaded_by_fkey" FOREIGN KEY ("uploaded_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "record_attachments" ADD CONSTRAINT "record_attachments_record_id_fkey" FOREIGN KEY ("record_id") REFERENCES "records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "record_attachments" ADD CONSTRAINT "record_attachments_field_id_fkey" FOREIGN KEY ("field_id") REFERENCES "data_fields"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "record_attachments" ADD CONSTRAINT "record_attachments_attachment_id_fkey" FOREIGN KEY ("attachment_id") REFERENCES "attachments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Database-owned update timestamps also cover writes made outside Prisma.
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "users_set_updated_at"
BEFORE UPDATE ON "users"
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER "table_permissions_set_updated_at"
BEFORE UPDATE ON "table_permissions"
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER "data_tables_set_updated_at"
BEFORE UPDATE ON "data_tables"
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER "data_fields_set_updated_at"
BEFORE UPDATE ON "data_fields"
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER "records_set_updated_at"
BEFORE UPDATE ON "records"
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER "views_set_updated_at"
BEFORE UPDATE ON "views"
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
