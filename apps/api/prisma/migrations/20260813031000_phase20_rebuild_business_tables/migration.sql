-- Phase 20 removes only the previous customer-contract business entities.
-- User, auth session, permission infrastructure, audit infrastructure and all
-- other system tables remain untouched. The seven replacement dynamic tables
-- are created by the separately auditable, transactional Excel import command.
-- Audit entries are retained, while references to business rows being removed
-- are detached so the audit infrastructure never contains dangling IDs.
UPDATE "audit_logs"
SET "table_id" = NULL,
    "record_id" = NULL
WHERE "table_id" IN (
        SELECT "id" FROM "data_tables"
        WHERE "name" IN ('客户合同信息表', '标准参编情况表')
      )
   OR "record_id" IN (
        SELECT record_row."id"
        FROM "records" AS record_row
        JOIN "data_tables" AS table_row ON table_row."id" = record_row."table_id"
        WHERE table_row."name" IN ('客户合同信息表', '标准参编情况表')
      );

UPDATE "data_tables"
SET "primary_field_id" = NULL
WHERE "name" IN ('客户合同信息表', '标准参编情况表');

DELETE FROM "data_tables"
WHERE "name" IN ('客户合同信息表', '标准参编情况表');
