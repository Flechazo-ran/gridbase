import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";

import { PrismaPg } from "@prisma/adapter-pg";
import { config as loadEnv } from "dotenv";
import { Pool } from "pg";

import { PrismaClient } from "../src/generated/prisma/client";

loadEnv({ path: resolve(__dirname, "../../../.env"), quiet: true });

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL is required");
}

const expectedTables = [
  "users",
  "table_permissions",
  "data_tables",
  "data_fields",
  "field_options",
  "records",
  "record_relations",
  "views",
  "view_filters",
  "view_sorts",
  "view_groups",
  "attachments",
  "record_attachments",
  "audit_logs",
] as const;

const authenticationTable = "auth_sessions";

const uuidDefaultTables = expectedTables.filter(
  (tableName) => tableName !== "audit_logs",
);

const expectedPartialIndexes = [
  "users_active_username_lower_uidx",
  "data_tables_active_name_lower_uidx",
  "data_fields_active_table_name_lower_uidx",
  "field_options_active_field_label_lower_uidx",
  "views_active_table_name_lower_uidx",
  "records_active_table_created_at_idx",
  "record_relations_active_identity_uidx",
  "record_relations_active_source_idx",
  "record_relations_active_target_idx",
] as const;

const expectedTriggerTables = [
  "users",
  "table_permissions",
  "data_tables",
  "data_fields",
  "records",
  "views",
] as const;

const expectedCheckConstraints = [
  "users_status_check",
  "table_permissions_permission_check",
  "data_fields_field_type_check",
  "data_fields_config_object_check",
  "records_data_object_check",
  "records_version_check",
  "views_type_check",
  "views_config_object_check",
  "view_sorts_direction_check",
  "view_groups_direction_check",
  "attachments_file_size_check",
  "audit_logs_action_check",
  "audit_logs_metadata_object_check",
] as const;

interface NamedDefinition {
  indexname: string;
  indexdef: string;
}

interface TableNameRow {
  table_name: string;
}

interface ExtensionRow {
  extname: string;
}

interface TriggerRow {
  event_object_table: string;
}

interface DefaultRow {
  table_name: string;
  column_default: string | null;
}

interface CountRow {
  count: string;
}

interface ConstraintRow {
  conname: string;
}

interface IdRow {
  id: string;
}

interface RecordDefaultsRow extends IdRow {
  data: unknown;
  version: string;
}

interface TimestampRow {
  updated_at: Date;
}

function pass(label: string): void {
  console.log(`PASS ${label}`);
}

async function expectPgError(
  label: string,
  expectedCode: string,
  operation: () => Promise<unknown>,
): Promise<void> {
  try {
    await operation();
  } catch (error: unknown) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === expectedCode
    ) {
      pass(label);
      return;
    }
    throw error;
  }
  throw new Error(`${label} did not reject with PostgreSQL ${expectedCode}`);
}

async function verify(): Promise<void> {
  const pool = new Pool({ connectionString });
  const prisma = new PrismaClient({ adapter: new PrismaPg(connectionString) });
  const fixtureSuffix = randomUUID().replaceAll("-", "").slice(0, 12);
  const fixtureUsername = `database_verify_${fixtureSuffix}`;
  const duplicateUsername = fixtureUsername.toUpperCase();

  let originalUserId: string | undefined;
  let activeUserId: string | undefined;
  let tableId: string | undefined;

  try {
    await prisma.$connect();
    await prisma.$queryRaw`SELECT 1`;
    pass("Prisma connection");

    const migrationResult = await pool.query<CountRow>(
      `SELECT COUNT(*)::text AS count
       FROM _prisma_migrations
       WHERE migration_name = '20260807083216_phase02_core_schema'
         AND finished_at IS NOT NULL
         AND rolled_back_at IS NULL`,
    );
    assert.equal(migrationResult.rows[0]?.count, "1");
    const authMigrationResult = await pool.query<CountRow>(
      `SELECT COUNT(*)::text AS count
       FROM _prisma_migrations
       WHERE migration_name = '20260807091805_phase03_auth_sessions'
         AND finished_at IS NOT NULL
         AND rolled_back_at IS NULL`,
    );
    assert.equal(authMigrationResult.rows[0]?.count, "1");
    pass("core schema and authentication migrations applied");

    const tableResult = await pool.query<TableNameRow>(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
    );
    const actualTables = new Set(tableResult.rows.map((row) => row.table_name));
    for (const tableName of expectedTables) {
      assert(actualTables.has(tableName), `missing table ${tableName}`);
    }
    pass("14 core tables");
    assert(actualTables.has(authenticationTable), "missing table auth_sessions");
    pass("authentication infrastructure table");

    const extensionResult = await pool.query<ExtensionRow>(
      `SELECT extname FROM pg_extension WHERE extname IN ('pgcrypto', 'pg_trgm')`,
    );
    const extensions = new Set(extensionResult.rows.map((row) => row.extname));
    assert(extensions.has("pgcrypto"));
    assert(extensions.has("pg_trgm"));
    pass("pgcrypto and pg_trgm extensions");

    const defaultResult = await pool.query<DefaultRow>(
      `SELECT table_name, column_default
       FROM information_schema.columns
       WHERE table_schema = 'public' AND column_name = 'id'`,
    );
    const defaults = new Map(
      defaultResult.rows.map((row) => [row.table_name, row.column_default]),
    );
    for (const tableName of uuidDefaultTables) {
      assert.match(defaults.get(tableName) ?? "", /gen_random_uuid\(\)/);
    }
    assert.match(defaults.get(authenticationTable) ?? "", /gen_random_uuid\(\)/);
    pass("core and authentication UUID database defaults");

    const indexResult = await pool.query<NamedDefinition>(
      `SELECT indexname, indexdef
       FROM pg_indexes
       WHERE schemaname = 'public'`,
    );
    const indexes = new Map(
      indexResult.rows.map((row) => [row.indexname, row.indexdef]),
    );
    for (const indexName of expectedPartialIndexes) {
      assert.match(indexes.get(indexName) ?? "", /WHERE .*deleted_at.* IS NULL/i);
    }
    assert.match(indexes.get("records_data_gin_idx") ?? "", /USING gin/i);
    assert.match(indexes.get("records_data_trgm_idx") ?? "", /gin_trgm_ops/i);
    pass("partial, JSONB GIN, and trigram indexes");
    assert.match(
      indexes.get("auth_sessions_token_hash_key") ?? "",
      /CREATE UNIQUE INDEX/i,
    );
    assert.match(indexes.get("auth_sessions_user_id_idx") ?? "", /user_id/i);
    assert.match(indexes.get("auth_sessions_expires_at_idx") ?? "", /expires_at/i);
    assert.match(
      indexes.get("auth_sessions_active_user_idx") ?? "",
      /WHERE .*revoked_at.* IS NULL/i,
    );
    pass("authentication session indexes");

    const authCascadeForeignKey = await pool.query<CountRow>(
      `SELECT COUNT(*)::text AS count
       FROM pg_constraint
       WHERE conrelid = 'auth_sessions'::regclass
         AND confrelid = 'users'::regclass
         AND contype = 'f'
         AND confdeltype = 'c'`,
    );
    assert.equal(authCascadeForeignKey.rows[0]?.count, "1");
    pass("authentication session user cascade");

    const triggerResult = await pool.query<TriggerRow>(
      `SELECT DISTINCT event_object_table
       FROM information_schema.triggers
       WHERE trigger_schema = 'public' AND action_statement LIKE '%set_updated_at%'`,
    );
    const triggerTables = new Set(
      triggerResult.rows.map((row) => row.event_object_table),
    );
    for (const tableName of expectedTriggerTables) {
      assert(triggerTables.has(tableName), `missing updated_at trigger on ${tableName}`);
    }
    pass("updated_at triggers");

    const constraintResult = await pool.query<ConstraintRow>(
      `SELECT conname
       FROM pg_constraint
       WHERE connamespace = 'public'::regnamespace AND contype = 'c'`,
    );
    const constraints = new Set(
      constraintResult.rows.map((row) => row.conname),
    );
    for (const constraintName of expectedCheckConstraints) {
      assert(constraints.has(constraintName), `missing CHECK ${constraintName}`);
    }
    pass("CHECK constraint introspection");

    const auditForeignKeys = await pool.query<CountRow>(
      `SELECT COUNT(*)::text AS count
       FROM pg_constraint
       WHERE conrelid = 'audit_logs'::regclass AND contype = 'f'`,
    );
    assert.equal(auditForeignKeys.rows[0]?.count, "0");
    pass("audit FK independence");

    const originalUser = await prisma.user.create({
      data: {
        username: fixtureUsername,
        displayName: "Database verification user",
        passwordHash: "database_verification_only",
      },
    });
    originalUserId = originalUser.id;
    assert.match(originalUser.id, /^[0-9a-f-]{36}$/i);
    assert.equal(
      (await prisma.user.findUnique({ where: { id: originalUser.id } }))?.username,
      fixtureUsername,
    );
    pass("Prisma read/write and DB-generated UUID");

    await expectPgError("active username case-insensitive unique", "23505", () =>
      pool.query(
        `INSERT INTO users (username, display_name, password_hash)
         VALUES ($1, 'Database verification duplicate', 'database_verification_only')`,
        [duplicateUsername],
      ),
    );

    await pool.query(`UPDATE users SET deleted_at = NOW() WHERE id = $1`, [
      originalUserId,
    ]);
    const reusedUser = await pool.query<IdRow>(
      `INSERT INTO users (username, display_name, password_hash)
       VALUES ($1, 'Database verification active user', 'database_verification_only')
       RETURNING id`,
      [duplicateUsername],
    );
    activeUserId = reusedUser.rows[0]?.id;
    assert(activeUserId);
    pass("soft-deleted username reuse");

    const verificationTokenHash = fixtureSuffix.padEnd(64, "0");
    const authSession = await prisma.authSession.create({
      data: {
        userId: activeUserId,
        tokenHash: verificationTokenHash,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    assert.match(authSession.id, /^[0-9a-f-]{36}$/i);
    await expectPgError("auth session token hash unique", "23505", () =>
      pool.query(
        `INSERT INTO auth_sessions (user_id, token_hash, expires_at)
         VALUES ($1, $2, NOW() + INTERVAL '1 minute')`,
        [activeUserId, verificationTokenHash],
      ),
    );
    pass("authentication session DB-generated UUID");

    const dataTable = await prisma.dataTable.create({
      data: {
        name: `database_verify_table_${fixtureSuffix}`,
        createdById: activeUserId,
      },
    });
    tableId = dataTable.id;

    const dataField = await prisma.dataField.create({
      data: {
        tableId,
        name: "database_verify_text",
        fieldType: "text",
      },
    });

    const sourceRecord = await prisma.record.create({ data: { tableId } });
    const targetRecord = await prisma.record.create({ data: { tableId } });

    const recordDefaults = await pool.query<RecordDefaultsRow>(
      `INSERT INTO records (table_id) VALUES ($1)
       RETURNING id, data, version::text`,
      [tableId],
    );
    assert.deepEqual(recordDefaults.rows[0]?.data, {});
    assert.equal(recordDefaults.rows[0]?.version, "1");
    pass("records defaults and version");

    await expectPgError("records JSONB object CHECK", "23514", () =>
      pool.query(`INSERT INTO records (table_id, data) VALUES ($1, '[]'::jsonb)`, [
        tableId,
      ]),
    );
    await expectPgError("records version CHECK", "23514", () =>
      pool.query(`INSERT INTO records (table_id, version) VALUES ($1, 0)`, [
        tableId,
      ]),
    );
    await expectPgError("data_fields config object CHECK", "23514", () =>
      pool.query(
        `INSERT INTO data_fields (table_id, name, field_type, config)
         VALUES ($1, 'database_verify_invalid_config', 'text', '[]'::jsonb)`,
        [tableId],
      ),
    );
    await expectPgError("attachments file_size CHECK", "23514", () =>
      pool.query(
        `INSERT INTO attachments (original_name, stored_name, storage_path, file_size)
         VALUES ('database-verify.txt', 'database-verify.txt', '/database-verify/test', -1)`,
      ),
    );

    await pool.query(
      `INSERT INTO table_permissions (user_id, table_id, permission)
       VALUES ($1, $2, 'view')`,
      [activeUserId, tableId],
    );
    await expectPgError("table_permissions unique", "23505", () =>
      pool.query(
        `INSERT INTO table_permissions (user_id, table_id, permission)
         VALUES ($1, $2, 'edit')`,
        [activeUserId, tableId],
      ),
    );

    const relationResult = await pool.query<IdRow>(
      `INSERT INTO record_relations
         (source_record_id, source_field_id, target_record_id)
       VALUES ($1, $2, $3)
       RETURNING id`,
      [sourceRecord.id, dataField.id, targetRecord.id],
    );
    const relationId = relationResult.rows[0]?.id;
    assert(relationId);
    await expectPgError("active record relation partial unique", "23505", () =>
      pool.query(
        `INSERT INTO record_relations
           (source_record_id, source_field_id, target_record_id)
         VALUES ($1, $2, $3)`,
        [sourceRecord.id, dataField.id, targetRecord.id],
      ),
    );
    await pool.query(`UPDATE record_relations SET deleted_at = NOW() WHERE id = $1`, [
      relationId,
    ]);
    await pool.query(
      `INSERT INTO record_relations
         (source_record_id, source_field_id, target_record_id)
       VALUES ($1, $2, $3)`,
      [sourceRecord.id, dataField.id, targetRecord.id],
    );
    pass("soft-deleted record relation reuse");

    const beforeUpdate = await pool.query<TimestampRow>(
      `SELECT updated_at FROM users WHERE id = $1`,
      [activeUserId],
    );
    await pool.query(`SELECT pg_sleep(0.01)`);
    const afterUpdate = await pool.query<TimestampRow>(
      `UPDATE users SET display_name = 'Database verification trigger updated'
       WHERE id = $1 RETURNING updated_at`,
      [activeUserId],
    );
    assert(
      (afterUpdate.rows[0]?.updated_at.getTime() ?? 0) >
        (beforeUpdate.rows[0]?.updated_at.getTime() ?? 0),
    );
    pass("updated_at trigger behavior");

    await pool.query(
      `INSERT INTO audit_logs
         (user_id, table_id, record_id, action, metadata)
       VALUES ($1, $2, $3, 'CREATE', $4::jsonb)`,
      [
        randomUUID(),
        randomUUID(),
        randomUUID(),
        JSON.stringify({ databaseVerificationId: fixtureSuffix }),
      ],
    );
    pass("audit write without referenced entities");

    console.log("Database verification completed successfully.");
  } finally {
    if (tableId) {
      await pool.query(`DELETE FROM data_tables WHERE id = $1`, [tableId]);
    }
    await pool.query(
      `DELETE FROM audit_logs
       WHERE metadata @> $1::jsonb`,
      [JSON.stringify({ databaseVerificationId: fixtureSuffix })],
    );
    if (activeUserId) {
      await pool.query(`DELETE FROM users WHERE id = $1`, [activeUserId]);
    }
    if (originalUserId) {
      await pool.query(`DELETE FROM users WHERE id = $1`, [originalUserId]);
    }
    await prisma.$disconnect();
    await pool.end();
  }
}

void verify().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
