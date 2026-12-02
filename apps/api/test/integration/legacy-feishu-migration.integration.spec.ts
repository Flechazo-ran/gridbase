import type { INestApplicationContext } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { chmod, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createHash } from "node:crypto";

import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/database/prisma.service";
import { AuditWriter } from "../../src/modules/audit/audit-writer.service";
import { CustomerContractStandardConfigService } from "../../src/modules/business/customer-contract-standard/business-config.service";
import { LEGACY_MIGRATION_MAPPING_VERSION, TARGET_SCHEMA_FINGERPRINT, migrationRunId } from "../../src/modules/migration/legacy-feishu/migration.constants";
import { MigrationDryRunWriter } from "../../src/modules/migration/legacy-feishu/migration-dry-run.writer";
import { MigrationFormalWriter } from "../../src/modules/migration/legacy-feishu/migration-formal.writer";
import { MigrationReportWriter } from "../../src/modules/migration/legacy-feishu/migration-report.writer";
import type { FormalMigrationBackupEvidence } from "../../src/modules/migration/legacy-feishu/migration.types";
import type { MappedContract, MappedParticipant, MigrationPreview } from "../../src/modules/migration/legacy-feishu/migration.types";
import { RecordsService } from "../../src/modules/records/records.service";
import { RecordQueryService } from "../../src/modules/views/record-query.service";
import { ViewsService } from "../../src/modules/views/views.service";

jest.setTimeout(120_000);

const fingerprint = {
  absolutePath: "/private/legacy_migration-synthetic-fixture.base",
  size: 1,
  modifiedAt: new Date(0).toISOString(),
  modifiedAtEpochMs: 0,
  sha256: "a".repeat(64),
  format: "FEISHU_BASE_JSON_GZIP_SNAPSHOT" as const,
};

const contract = (sourceRecordId: string, amount: number, paid: number, date: string): MappedContract => ({
  sourceTableId: "legacy-contracts",
  sourceRecordId,
  sourceRecordFingerprint: sourceRecordId.padEnd(64, "a").slice(0, 64).replace(/[^a-f0-9]/gu, "a"),
  classification: "TEST",
  classificationEvidence: ["SYNTHETIC_TEST_FIXTURE"],
  classificationReason: "Synthetic integration fixture",
  status: "READY",
  raw: { customerUnit: "测试单位A", standardName: "测试标准A", signedDate: date, contractAmount: amount, paidAmount: paid, contractContact: sourceRecordId.endsWith("1") ? "联系人A" : "联系人B", phone: sourceRecordId.endsWith("1") ? "010-00000001" : "010-00000002", email: sourceRecordId.endsWith("1") ? "a@example.test" : "", notes: "TEST fixture" },
  target: { customerUnit: "测试单位A", standardName: "测试标准A", signedDate: date, contractAmount: amount, paidAmount: paid, contractContact: sourceRecordId.endsWith("1") ? "联系人A" : "联系人B", phone: sourceRecordId.endsWith("1") ? "010-00000001" : "010-00000002", email: sourceRecordId.endsWith("1") ? "a@example.test" : null, notes: "TEST fixture" },
  normalizationRules: ["NFKC"],
  attachmentCount: 0,
  issues: [],
});

const participant = (sourceRecordId: string, unit: string, order: number, matches: string[]): MappedParticipant => ({
  sourceTableId: "legacy-participants",
  sourceRecordId,
  sourceRecordFingerprint: sourceRecordId.padEnd(64, "b").slice(0, 64).replace(/[^a-f0-9]/gu, "b"),
  classification: "TEST",
  classificationEvidence: ["SYNTHETIC_TEST_FIXTURE"],
  classificationReason: "Synthetic integration fixture",
  status: "READY",
  raw: { standardName: "测试标准A", participantUnit: unit, participantOrder: order, importBatch: "TEST", notes: "" },
  target: { standardName: "测试标准A", participantUnit: unit, participantOrder: order, notes: null },
  matchedContractSourceRecordIds: matches,
  normalizationRules: ["NFKC", "EXACT_UNIT_AND_STANDARD_MATCH"],
  issues: [],
});

function preview(): MigrationPreview {
  const contracts = [contract("legacy-contract-1", 100_000, 100_000, "2026-01-01"), contract("legacy-contract-2", 50_000, 20_000, "2026-02-01")];
  const participants = [participant("legacy-participant-1", "测试单位A", 1, contracts.map((row) => row.sourceRecordId)), participant("legacy-participant-2", "测试单位X", 2, [])];
  const resolutionFingerprint = "d".repeat(64);
  return {
    mappingVersion: LEGACY_MIGRATION_MAPPING_VERSION,
    sourceFingerprint: fingerprint,
    targetSchemaFingerprint: TARGET_SCHEMA_FINGERPRINT,
    migrationRunId: migrationRunId(fingerprint.sha256, resolutionFingerprint),
    resolutionFingerprint,
    decisionVersion: "synthetic-v1",
    resolutionApplied: true,
    expectedCounts: {
      formalContracts: 0, testContracts: 2, unknownContracts: 0,
      readyContracts: 2, readyParticipants: 2,
      participantsWithNoContract: 1, participantsWithOneContract: 0, participantsWithMultipleContracts: 1,
      activeRelationEdges: 2,
      contractContactNonblank: 2, phoneNonblank: 2, emailNonblank: 1,
    },
    relationExpectation: {
      status: "RELATION_EXPECTATION_REVISED",
      reason: "Synthetic exact-match fixture",
      provisional: { participantsWithNoContract: 1, participantsWithOneContract: 0, participantsWithMultipleContracts: 1, activeRelationEdges: 2 },
      approved: { participantsWithNoContract: 1, participantsWithOneContract: 0, participantsWithMultipleContracts: 1, activeRelationEdges: 2 },
      normalizationDerivedNewExactMatches: 0,
      normalizationDerivedParticipantSourceRecordIds: [],
    },
    status: "PREVIEW_READY",
    tableAssessments: [],
    contracts,
    participants,
    issues: [],
    counts: {
      sourceTables: 7, sourceRecords: 4,
      contractsReady: 2, contractsReview: 0, contractsExcluded: 0,
      participantsReady: 2, participantsReview: 0, participantsExcluded: 0,
      participantsWithNoContract: 1, participantsWithOneContract: 0, participantsWithMultipleContracts: 1,
      manualReviewItems: 0,
    },
  };
}

function formalPreview(): MigrationPreview {
  const value = preview();
  value.contracts = value.contracts.map((row) => ({ ...row, classification: "FORMAL", classificationEvidence: ["SYNTHETIC_FORMAL_TEST"], classificationReason: "Synthetic formal-writer fixture" }));
  value.expectedCounts = { ...value.expectedCounts!, formalContracts: 2, testContracts: 0 };
  return value;
}

function lockFor(value: MigrationPreview) {
  return {
    sourceFingerprint: value.sourceFingerprint.sha256,
    mappingVersion: value.mappingVersion,
    targetSchemaFingerprint: value.targetSchemaFingerprint,
    resolutionFingerprint: value.resolutionFingerprint!,
    migrationRunId: value.migrationRunId,
    counts: {
      contracts: 2,
      participants: 2,
      relations: 2,
      participantsWithNoContract: 1,
      participantsWithOneContract: 0,
      participantsWithMultipleContracts: 1,
      contractContactNonblank: 2,
      phoneNonblank: 2,
      emailNonblank: 1,
      formalContracts: 2,
      testContracts: 0,
      unknownContracts: 0,
    },
  };
}

async function backupEvidence(): Promise<FormalMigrationBackupEvidence> {
  const directory = await mkdtemp(resolve(tmpdir(), "legacy_migration-formal-"));
  const path = resolve(directory, "pre-migration.dump");
  const content = Buffer.from("SANITIZED POSTGRES BACKUP EVIDENCE");
  await writeFile(path, content, { mode: 0o600 });
  await chmod(path, 0o600);
  return {
    path,
    size: content.length,
    sha256: createHash("sha256").update(content).digest("hex"),
    restoreListStatus: "PASS",
    testRestoreStatus: "PASS",
  };
}

describe("Legacy migration Legacy migration dry-run", () => {
  let app: INestApplicationContext;
  let prisma: PrismaService;
  let config: CustomerContractStandardConfigService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef;
    await app.init();
    prisma = app.get(PrismaService);
    config = app.get(CustomerContractStandardConfigService);
  });

  beforeEach(async () => {
    const admin = await prisma.user.findFirstOrThrow({ where: { isAdmin: true, status: "active", deletedAt: null } });
    const status = await config.apply(admin.id);
    const resolution = status.resolution!;
    await prisma.recordRelation.deleteMany({ where: { sourceFieldId: resolution.participants.fields.relatedContracts!.id } });
    await prisma.record.deleteMany({ where: { tableId: { in: [resolution.contracts.id, resolution.participants.id] } } });
    await prisma.auditLog.deleteMany();
  });

  afterAll(async () => { await app.close(); });

  it("writes ready rows atomically through generic services and verifies computed storage", async () => {
    const writer = new MigrationDryRunWriter(prisma, config, app.get(RecordsService));
    const verification = await writer.writeAndVerify(preview());
    expect(verification).toMatchObject({
      status: "PASS",
      contractsCreated: 2,
      participantsCreated: 2,
      relationEdgesCreated: 2,
      contractContactNonblank: 2,
      phoneNonblank: 2,
      emailNonblank: 1,
      participantsWithNoContract: 1,
      participantsWithOneContract: 0,
      participantsWithMultipleContracts: 1,
      participantOrderComplete: true,
      relationRowsVerified: 2,
      signedViewRows: 1,
      unsignedViewRows: 1,
      formulaValuesPersisted: 0,
      relationValuesPersisted: 0,
      rollupValuesPersisted: 0,
      activeBusinessTables: 2,
      forbiddenPhysicalTables: [],
    });
    expect(verification.auditRowsCreated).toBe(4);
    const status = await config.verify();
    const relationFieldId = status.resolution!.participants.fields.relatedContracts!.id;
    const participantRecords = await prisma.record.findMany({ where: { tableId: status.resolution!.participants.id, deletedAt: null } });
    expect(participantRecords).toHaveLength(2);
    expect(participantRecords.every((record) => !Object.hasOwn(record.data as object, relationFieldId))).toBe(true);
    expect(await prisma.recordRelation.count({ where: { sourceFieldId: relationFieldId, deletedAt: null } })).toBe(2);
  });

  it("rolls back every formal record, relation, trace, and summary when the summary write fails", async () => {
    const value = formalPreview();
    const writer = new MigrationFormalWriter(
      prisma,
      config,
      app.get(RecordsService),
      app.get(AuditWriter),
      app.get(ViewsService),
      app.get(RecordQueryService),
      { lock: lockFor(value), allowDisposableForTests: true },
    );
    const backup = await backupEvidence();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION legacy_migration_fail_migration_summary() RETURNS trigger AS $$
      BEGIN
        IF NEW.metadata->>'eventType' = 'LEGACY_MIGRATION_COMMITTED' THEN
          RAISE EXCEPTION 'LEGACY_MIGRATION_FORCED_SUMMARY_FAILURE';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER legacy_migration_fail_migration_summary_trigger BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION legacy_migration_fail_migration_summary()`);
    try {
      await expect(writer.commit(value, {
        mode: "commit",
        confirmation: value.migrationRunId,
        expectedDatabaseName: "internal_multitable_legacy_migration_preview",
        backup,
        migrationCodeGitCommit: "synthetic-test-commit",
      })).rejects.toThrow();
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS legacy_migration_fail_migration_summary_trigger ON audit_logs`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS legacy_migration_fail_migration_summary()`);
    }
    const status = await config.verify();
    const resolution = status.resolution!;
    expect(await prisma.record.count({ where: { tableId: { in: [resolution.contracts.id, resolution.participants.id] } } })).toBe(0);
    expect(await prisma.recordRelation.count({ where: { sourceFieldId: resolution.participants.fields.relatedContracts!.id } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: "IMPORT" } })).toBe(0);
  });

  it("commits once, verifies aggregate-safe evidence, and rejects the identical retry", async () => {
    const value = formalPreview();
    const writer = new MigrationFormalWriter(
      prisma,
      config,
      app.get(RecordsService),
      app.get(AuditWriter),
      app.get(ViewsService),
      app.get(RecordQueryService),
      { lock: lockFor(value), allowDisposableForTests: true },
    );
    const backup = await backupEvidence();
    const input = {
      mode: "commit",
      confirmation: value.migrationRunId,
      expectedDatabaseName: "internal_multitable_legacy_migration_preview",
      backup,
      migrationCodeGitCommit: "synthetic-test-commit",
    };
    const verification = await writer.commit(value, input);
    expect(verification).toMatchObject({
      status: "PASS",
      contractsCreated: 2,
      participantsCreated: 2,
      relationEdgesCreated: 2,
      contractSourceTraces: 2,
      participantSourceTraces: 2,
      migrationSummaryAudits: 1,
      signedViewRows: 1,
      unsignedViewRows: 1,
      resultFingerprintMatches: true,
      unexpectedRecords: 0,
      sensitiveAuditMetadataFound: false,
    });
    const reportDirectory = await mkdtemp(resolve(tmpdir(), "legacy_migration-formal-report-"));
    await new MigrationReportWriter(reportDirectory).writeFormalVerification(verification);
    const reportPath = resolve(reportDirectory, "formal-migration-verification.json");
    const report = await readFile(reportPath, "utf8");
    expect(report).not.toContain("联系人A");
    expect(report).not.toContain("010-00000001");
    expect(report).not.toContain("a@example.test");
    expect((await stat(reportPath)).mode & 0o777).toBe(0o600);
    await expect(writer.commit(value, input)).rejects.toThrow("MIGRATION_ALREADY_COMMITTED");
    const afterRetry = await writer.verify(value, backup, true, input.expectedDatabaseName);
    expect(afterRetry).toMatchObject({ status: "PASS", duplicateRetryRejected: true, contractsCreated: 2, participantsCreated: 2, relationEdgesCreated: 2, migrationSummaryAudits: 1 });
  });

  it("rejects a wrong confirmation before any formal write", async () => {
    const value = formalPreview();
    const writer = new MigrationFormalWriter(
      prisma,
      config,
      app.get(RecordsService),
      app.get(AuditWriter),
      app.get(ViewsService),
      app.get(RecordQueryService),
      { lock: lockFor(value), allowDisposableForTests: true },
    );
    await expect(writer.commit(value, {
      mode: "commit",
      confirmation: "wrong",
      expectedDatabaseName: "internal_multitable_legacy_migration_preview",
      backup: await backupEvidence(),
      migrationCodeGitCommit: "synthetic-test-commit",
    })).rejects.toThrow("MIGRATION_COMMIT_CONFIRMATION_INVALID");
    expect(await prisma.auditLog.count()).toBe(0);
  });
});
