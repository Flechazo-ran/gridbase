import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";

import type { GridViewDto, JsonValue } from "@internal-multitable/shared";

import { PrismaService } from "../../../database/prisma.service";
import type { Prisma } from "../../../generated/prisma/client";
import { AuditWriter } from "../../audit/audit-writer.service";
import type { AuthUserDto } from "../../auth/auth.types";
import {
  CustomerContractStandardConfigService,
  type BusinessConfigurationResolution,
} from "../../business/customer-contract-standard/business-config.service";
import { RecordsService } from "../../records/records.service";
import { RecordQueryService } from "../../views/record-query.service";
import { ViewsService } from "../../views/views.service";
import {
  FORMAL_MIGRATION_LOCK,
  LEGACY_MIGRATION_MAPPING_VERSION,
  TARGET_SCHEMA_FINGERPRINT,
  migrationRunId,
} from "./migration.constants";
import { MigrationDryRunWriter } from "./migration-dry-run.writer";
import type {
  FormalMigrationBackupEvidence,
  FormalMigrationCommitInput,
  FormalMigrationVerification,
  MigrationPreview,
} from "./migration.types";

interface MigrationLock {
  sourceFingerprint: string;
  mappingVersion: string;
  targetSchemaFingerprint: string;
  resolutionFingerprint: string;
  migrationRunId: string;
  counts: {
    contracts: number;
    participants: number;
    relations: number;
    participantsWithNoContract: number;
    participantsWithOneContract: number;
    participantsWithMultipleContracts: number;
    contractContactNonblank: number;
    phoneNonblank: number;
    emailNonblank: number;
    formalContracts: number;
    testContracts: number;
    unknownContracts: number;
  };
}

interface FormalWriterOptions {
  lock?: MigrationLock;
  allowDisposableForTests?: boolean;
}

const TRACE_EVENT = "LEGACY_RECORD_MIGRATED";
const SUMMARY_EVENT = "LEGACY_MIGRATION_COMMITTED";

export class MigrationFormalWriter {
  private readonly lock: MigrationLock;
  private readonly allowDisposableForTests: boolean;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: CustomerContractStandardConfigService,
    private readonly records: RecordsService,
    private readonly audit: AuditWriter,
    private readonly views: ViewsService,
    private readonly query: RecordQueryService,
    options: FormalWriterOptions = {},
  ) {
    if ((options.lock || options.allowDisposableForTests) && process.env.NODE_ENV !== "test") {
      throw new Error("MIGRATION_TEST_OVERRIDE_FORBIDDEN");
    }
    this.lock = options.lock ?? FORMAL_MIGRATION_LOCK;
    this.allowDisposableForTests = options.allowDisposableForTests ?? false;
  }

  async commit(preview: MigrationPreview, input: FormalMigrationCommitInput): Promise<FormalMigrationVerification> {
    const databaseName = this.requireExplicitCommit(preview, input);
    await this.validateBackup(input.backup);
    const { resolution, admin } = await this.preflight(preview);

    await this.prisma.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT 1::int AS locked FROM pg_advisory_xact_lock(hashtextextended(${preview.migrationRunId}, 0))`;
      if (await this.summaryCount(preview.migrationRunId, transaction) > 0) throw new Error("MIGRATION_ALREADY_COMMITTED");
      await this.requireTargetEmpty(resolution, transaction);

      const readyContracts = preview.contracts.filter((row) => row.status === "READY");
      const readyParticipants = preview.participants.filter((row) => row.status === "READY");
      const contractCreates = readyContracts.map((row) => ({
        clientId: row.sourceRecordId,
        data: this.compact({
          [resolution.contracts.fields.customerUnit!.id]: row.target.customerUnit,
          [resolution.contracts.fields.standardName!.id]: row.target.standardName,
          [resolution.contracts.fields.signedDate!.id]: row.target.signedDate,
          [resolution.contracts.fields.contractContact!.id]: row.target.contractContact,
          [resolution.contracts.fields.phone!.id]: row.target.phone,
          [resolution.contracts.fields.email!.id]: row.target.email,
          [resolution.contracts.fields.contractAmount!.id]: row.target.contractAmount,
          [resolution.contracts.fields.paidAmount!.id]: row.target.paidAmount,
          [resolution.contracts.fields.notes!.id]: row.target.notes,
        }),
      }));
      const contractResult = await this.records.batchWrite(
        resolution.contracts.id,
        { creates: contractCreates, updates: [] },
        admin,
        { actorUserId: admin.id, ipAddress: null },
        transaction,
      );
      const targetContractBySource = new Map(contractResult.created.map((row) => [row.clientId, row.record.id]));
      const contractSource = new Map(readyContracts.map((row) => [row.sourceRecordId, row]));
      const participantCreates = readyParticipants.map((row) => ({
        clientId: row.sourceRecordId,
        data: this.compact({
          [resolution.participants.fields.standardName!.id]: row.target.standardName,
          [resolution.participants.fields.participantUnit!.id]: row.target.participantUnit,
          [resolution.participants.fields.participantOrder!.id]: row.target.participantOrder,
          [resolution.participants.fields.relatedContracts!.id]: row.matchedContractSourceRecordIds
            .flatMap((sourceId) => {
              const targetId = targetContractBySource.get(sourceId);
              const source = contractSource.get(sourceId);
              return targetId && source ? [{ targetId, signedDate: source.target.signedDate }] : [];
            })
            .sort((left, right) => this.dateOrder(left.signedDate) - this.dateOrder(right.signedDate) || left.targetId.localeCompare(right.targetId))
            .map((entry) => entry.targetId),
          [resolution.participants.fields.notes!.id]: row.target.notes,
        }),
      }));
      const participantResult = await this.records.batchWrite(
        resolution.participants.id,
        { creates: participantCreates, updates: [] },
        admin,
        { actorUserId: admin.id, ipAddress: null },
        transaction,
      );

      for (const row of contractResult.created) {
        const source = contractSource.get(row.clientId)!;
        await this.writeTrace(transaction, admin.id, resolution.contracts.id, row.record.id, source.sourceRecordId, source.sourceRecordFingerprint, "CONTRACT", preview.migrationRunId);
      }
      const participantSource = new Map(readyParticipants.map((row) => [row.sourceRecordId, row]));
      for (const row of participantResult.created) {
        const source = participantSource.get(row.clientId)!;
        await this.writeTrace(transaction, admin.id, resolution.participants.id, row.record.id, source.sourceRecordId, source.sourceRecordFingerprint, "PARTICIPANT", preview.migrationRunId);
      }

      const [contracts, participants, relations, traces] = await Promise.all([
        transaction.record.count({ where: { tableId: resolution.contracts.id, deletedAt: null } }),
        transaction.record.count({ where: { tableId: resolution.participants.id, deletedAt: null } }),
        transaction.recordRelation.count({ where: { sourceFieldId: resolution.participants.fields.relatedContracts!.id, deletedAt: null } }),
        this.traceCount(preview.migrationRunId, transaction),
      ]);
      if (contracts !== this.lock.counts.contracts || participants !== this.lock.counts.participants || relations !== this.lock.counts.relations || traces !== contracts + participants) {
        throw new Error("MIGRATION_TRANSACTION_VERIFICATION_FAILED");
      }
      const committedAt = new Date().toISOString();
      await this.audit.write({
        action: "IMPORT",
        actorUserId: admin.id,
        ipAddress: null,
        metadata: {
          entityType: "migration",
          resourceType: "migration",
          resourceId: preview.migrationRunId,
          displayName: SUMMARY_EVENT,
          eventType: SUMMARY_EVENT,
          migrationRunId: preview.migrationRunId,
          sourceFingerprint: preview.sourceFingerprint.sha256,
          mappingVersion: preview.mappingVersion,
          targetSchemaFingerprint: preview.targetSchemaFingerprint,
          resolutionFingerprint: preview.resolutionFingerprint!,
          contractsMigrated: contracts,
          participationsMigrated: participants,
          relationsCreated: relations,
          testSkipped: this.lock.counts.testContracts,
          unknownSkipped: this.lock.counts.unknownContracts,
          committedAt,
          actorContext: "legacy_migrationb_formal_cli",
        },
      }, transaction);
    }, { timeout: 120_000 });

    return this.verify(preview, input.backup, false, databaseName);
  }

  async verify(
    preview: MigrationPreview,
    backup: FormalMigrationBackupEvidence,
    duplicateRetryRejected: boolean,
    expectedDatabaseName?: string,
  ): Promise<FormalMigrationVerification> {
    this.requireFrozenPreview(preview);
    const databaseName = this.requireFormalDatabase(expectedDatabaseName);
    await this.validateBackup(backup);
    const configuration = await this.config.verify();
    if (configuration.status !== "PASS" || !configuration.resolution) throw new Error("BUSINESS_CONFIGURATION_INVALID");
    const resolution = configuration.resolution;
    const admin = await this.adminUser();
    const base = await new MigrationDryRunWriter(this.prisma, this.config, this.records).verify(preview, databaseName, admin);
    const [contractRows, participantRows, relations, traceRows, summaryRows, deletedContracts, deletedParticipants, viewCounts] = await Promise.all([
      this.prisma.record.findMany({ where: { tableId: resolution.contracts.id, deletedAt: null } }),
      this.prisma.record.findMany({ where: { tableId: resolution.participants.id, deletedAt: null } }),
      this.prisma.recordRelation.findMany({ where: { sourceFieldId: resolution.participants.fields.relatedContracts!.id, deletedAt: null }, orderBy: [{ sourceRecordId: "asc" }, { position: "asc" }, { id: "asc" }] }),
      this.traceRows(preview.migrationRunId),
      this.summaryRows(preview.migrationRunId),
      this.prisma.record.count({ where: { tableId: resolution.contracts.id, deletedAt: { not: null } } }),
      this.prisma.record.count({ where: { tableId: resolution.participants.id, deletedAt: { not: null } } }),
      this.viewCounts(resolution, admin),
    ]);
    const differences = [...base.differences];
    if (summaryRows.length !== 1) differences.push(`Migration summary audit：expected 1, actual ${summaryRows.length}`);
    if (deletedContracts !== 0 || deletedParticipants !== 0) differences.push(`Target deleted Records 非空：${deletedContracts}/${deletedParticipants}`);
    const sourceTrace = this.verifySourceTraces(preview, traceRows, resolution, contractRows, participantRows, differences);
    const fingerprints = this.resultFingerprints(preview, resolution, contractRows, participantRows, relations, sourceTrace.targetBySource, differences);
    const expectedViewCounts: Record<string, number> = {
      contractAll: this.lock.counts.contracts,
      customer: this.lock.counts.contracts,
      contracts: this.lock.counts.contracts,
      participantAllDefault: this.lock.counts.participants,
      participantAll: this.lock.counts.participants,
      participantPreview: this.lock.counts.participants,
      signed: this.lock.counts.participantsWithOneContract + this.lock.counts.participantsWithMultipleContracts,
      unsigned: this.lock.counts.participantsWithNoContract,
    };
    for (const [key, expected] of Object.entries(expectedViewCounts)) if (viewCounts[key] !== expected) differences.push(`View ${key}：expected ${expected}, actual ${viewCounts[key]}`);
    if (sourceTrace.contracts !== this.lock.counts.contracts) differences.push(`合同 Source Trace：expected ${this.lock.counts.contracts}, actual ${sourceTrace.contracts}`);
    if (sourceTrace.participants !== this.lock.counts.participants) differences.push(`参编 Source Trace：expected ${this.lock.counts.participants}, actual ${sourceTrace.participants}`);
    if (!fingerprints.matches) differences.push("Formal result fingerprint 与 approved preview 不一致");
    const sensitiveAuditMetadataFound = [...traceRows, ...summaryRows].some((row) => this.hasSensitiveAuditMetadata(row.metadata));
    if (sensitiveAuditMetadataFound) differences.push("Migration Audit metadata 包含敏感 raw 字段");
    const unexpectedRecords = Math.max(0, contractRows.length + participantRows.length - sourceTrace.validTargets);
    if (unexpectedRecords > 0) differences.push(`发现无有效 Source Trace 的 Target Records：${unexpectedRecords}`);
    const summary = summaryRows[0];
    if (summary && !this.summaryMatches(summary.metadata, preview)) differences.push("Migration summary audit metadata 与冻结身份/计数不一致");
    return {
      migrationRunId: preview.migrationRunId,
      mappingVersion: preview.mappingVersion,
      resolutionFingerprint: preview.resolutionFingerprint!,
      sourceFingerprint: preview.sourceFingerprint.sha256,
      targetSchemaFingerprint: preview.targetSchemaFingerprint,
      databaseName,
      committedAt: summary?.createdAt.toISOString() ?? "",
      backup,
      contractsCreated: contractRows.length,
      participantsCreated: participantRows.length,
      relationEdgesCreated: relations.length,
      contractSourceTraces: sourceTrace.contracts,
      participantSourceTraces: sourceTrace.participants,
      contractContactNonblank: base.contractContactNonblank,
      phoneNonblank: base.phoneNonblank,
      emailNonblank: base.emailNonblank,
      participantsWithNoContract: base.participantsWithNoContract,
      participantsWithOneContract: base.participantsWithOneContract,
      participantsWithMultipleContracts: base.participantsWithMultipleContracts,
      participantOrderComplete: base.participantOrderComplete,
      relationRowsVerified: base.relationRowsVerified,
      signedViewRows: viewCounts.signed ?? -1,
      unsignedViewRows: viewCounts.unsigned ?? -1,
      businessViewCounts: viewCounts,
      recordCreateAudits: base.auditRowsCreated,
      migrationSummaryAudits: summaryRows.length,
      sensitiveAuditMetadataFound,
      formulaValuesPersisted: base.formulaValuesPersisted,
      relationValuesPersisted: base.relationValuesPersisted,
      rollupValuesPersisted: base.rollupValuesPersisted,
      expectedResultFingerprint: fingerprints.expected,
      actualResultFingerprint: fingerprints.actual,
      resultFingerprintMatches: fingerprints.matches,
      unexpectedRecords,
      deletedContracts,
      deletedParticipants,
      duplicateRetryRejected,
      status: differences.length === 0 ? "PASS" : "FAIL",
      differences,
    };
  }

  private async preflight(preview: MigrationPreview): Promise<{ resolution: BusinessConfigurationResolution; admin: AuthUserDto }> {
    this.requireFrozenPreview(preview);
    if (TARGET_SCHEMA_FINGERPRINT !== this.lock.targetSchemaFingerprint) throw new Error("TARGET_SCHEMA_FINGERPRINT_MISMATCH");
    const configuration = await this.config.verify();
    if (configuration.status !== "PASS" || !configuration.resolution) throw new Error("BUSINESS_CONFIGURATION_INVALID");
    if (await this.summaryCount(preview.migrationRunId) > 0) throw new Error("MIGRATION_ALREADY_COMMITTED");
    await this.requireTargetEmpty(configuration.resolution, this.prisma);
    return { resolution: configuration.resolution, admin: await this.adminUser() };
  }

  private requireExplicitCommit(preview: MigrationPreview, input: FormalMigrationCommitInput): string {
    this.requireFrozenPreview(preview);
    if (input.mode !== "commit") throw new Error("MIGRATION_COMMIT_MODE_REQUIRED");
    if (input.confirmation !== this.lock.migrationRunId) throw new Error("MIGRATION_COMMIT_CONFIRMATION_INVALID");
    if (!input.migrationCodeGitCommit.trim()) throw new Error("MIGRATION_CODE_GIT_COMMIT_REQUIRED");
    return this.requireFormalDatabase(input.expectedDatabaseName);
  }

  private requireFrozenPreview(preview: MigrationPreview): void {
    const readyContracts = preview.contracts.filter((row) => row.status === "READY");
    const readyParticipants = preview.participants.filter((row) => row.status === "READY");
    const relationEdges = readyParticipants.reduce((sum, row) => sum + row.matchedContractSourceRecordIds.length, 0);
    const identityMatches = preview.sourceFingerprint.sha256 === this.lock.sourceFingerprint
      && preview.mappingVersion === this.lock.mappingVersion
      && preview.mappingVersion === LEGACY_MIGRATION_MAPPING_VERSION
      && preview.targetSchemaFingerprint === this.lock.targetSchemaFingerprint
      && preview.targetSchemaFingerprint === TARGET_SCHEMA_FINGERPRINT
      && preview.resolutionFingerprint === this.lock.resolutionFingerprint
      && preview.migrationRunId === this.lock.migrationRunId
      && migrationRunId(preview.sourceFingerprint.sha256, preview.resolutionFingerprint ?? "") === this.lock.migrationRunId;
    if (!identityMatches) throw new Error("MIGRATION_IDENTITY_MISMATCH");
    if (!preview.resolutionApplied || preview.status !== "PREVIEW_READY" || preview.counts.manualReviewItems !== 0 || !preview.expectedCounts) throw new Error("MIGRATION_RESOLUTION_REQUIRED");
    const countsMatch = readyContracts.length === this.lock.counts.contracts
      && readyParticipants.length === this.lock.counts.participants
      && relationEdges === this.lock.counts.relations
      && preview.expectedCounts.participantsWithNoContract === this.lock.counts.participantsWithNoContract
      && preview.expectedCounts.participantsWithOneContract === this.lock.counts.participantsWithOneContract
      && preview.expectedCounts.participantsWithMultipleContracts === this.lock.counts.participantsWithMultipleContracts
      && preview.expectedCounts.contractContactNonblank === this.lock.counts.contractContactNonblank
      && preview.expectedCounts.phoneNonblank === this.lock.counts.phoneNonblank
      && preview.expectedCounts.emailNonblank === this.lock.counts.emailNonblank
      && preview.expectedCounts.formalContracts === this.lock.counts.formalContracts
      && preview.expectedCounts.testContracts === this.lock.counts.testContracts
      && preview.expectedCounts.unknownContracts === this.lock.counts.unknownContracts;
    if (!countsMatch) throw new Error("MIGRATION_FROZEN_DATASET_MISMATCH");
  }

  private requireFormalDatabase(expectedDatabaseName?: string): string {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) throw new Error("DATABASE_URL_REQUIRED");
    const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.replace(/^\//, ""));
    if (!expectedDatabaseName || databaseName !== expectedDatabaseName) throw new Error("MIGRATION_FORMAL_TARGET_AMBIGUOUS");
    if (!this.allowDisposableForTests && /(?:_test|_e2e|_perf|_preview|_dryrun|_rebuild|legacy_migration)/iu.test(databaseName)) throw new Error("MIGRATION_FORMAL_TARGET_FORBIDDEN");
    return databaseName;
  }

  private async requireTargetEmpty(resolution: BusinessConfigurationResolution, client: Prisma.TransactionClient | PrismaService): Promise<void> {
    const count = await client.record.count({ where: { tableId: { in: [resolution.contracts.id, resolution.participants.id] } } });
    if (count !== 0) throw new Error("MIGRATION_TARGET_NOT_EMPTY");
  }

  private async writeTrace(client: Prisma.TransactionClient, actorUserId: string, tableId: string, recordId: string, sourceRecordId: string, sourceRecordFingerprint: string, sourceEntityType: "CONTRACT" | "PARTICIPANT", runId: string): Promise<void> {
    await this.audit.write({
      action: "IMPORT",
      actorUserId,
      tableId,
      recordId,
      ipAddress: null,
      metadata: {
        entityType: "record",
        resourceType: "record",
        resourceId: recordId,
        eventType: TRACE_EVENT,
        migrationRunId: runId,
        sourceRecordId,
        sourceRecordFingerprint,
        sourceEntityType,
      },
    }, client);
  }

  private async summaryCount(runId: string, client: Prisma.TransactionClient | PrismaService = this.prisma): Promise<number> {
    return client.auditLog.count({ where: { action: "IMPORT", AND: [{ metadata: { path: ["eventType"], equals: SUMMARY_EVENT } }, { metadata: { path: ["migrationRunId"], equals: runId } }] } });
  }

  private async traceCount(runId: string, client: Prisma.TransactionClient | PrismaService = this.prisma): Promise<number> {
    return client.auditLog.count({ where: { action: "IMPORT", AND: [{ metadata: { path: ["eventType"], equals: TRACE_EVENT } }, { metadata: { path: ["migrationRunId"], equals: runId } }] } });
  }

  private traceRows(runId: string) {
    return this.prisma.auditLog.findMany({ where: { action: "IMPORT", AND: [{ metadata: { path: ["eventType"], equals: TRACE_EVENT } }, { metadata: { path: ["migrationRunId"], equals: runId } }] }, orderBy: { id: "asc" } });
  }

  private summaryRows(runId: string) {
    return this.prisma.auditLog.findMany({ where: { action: "IMPORT", AND: [{ metadata: { path: ["eventType"], equals: SUMMARY_EVENT } }, { metadata: { path: ["migrationRunId"], equals: runId } }] }, orderBy: { id: "asc" } });
  }

  private verifySourceTraces(
    preview: MigrationPreview,
    traces: Array<{ recordId: string | null; tableId: string | null; metadata: unknown }>,
    resolution: BusinessConfigurationResolution,
    contractRows: Array<{ id: string }>,
    participantRows: Array<{ id: string }>,
    differences: string[],
  ): { contracts: number; participants: number; validTargets: number; targetBySource: Map<string, string> } {
    const expected = new Map<string, { fingerprint: string; entity: "CONTRACT" | "PARTICIPANT"; tableId: string }>([
      ...preview.contracts.filter((row) => row.status === "READY").map((row) => [row.sourceRecordId, { fingerprint: row.sourceRecordFingerprint, entity: "CONTRACT", tableId: resolution.contracts.id }] as const),
      ...preview.participants.filter((row) => row.status === "READY").map((row) => [row.sourceRecordId, { fingerprint: row.sourceRecordFingerprint, entity: "PARTICIPANT", tableId: resolution.participants.id }] as const),
    ]);
    const targetIds = new Set([...contractRows, ...participantRows].map((row) => row.id));
    const targetBySource = new Map<string, string>();
    let contracts = 0;
    let participants = 0;
    let validTargets = 0;
    for (const trace of traces) {
      const metadata = this.object(trace.metadata);
      const sourceId = this.text(metadata.sourceRecordId);
      const source = expected.get(sourceId);
      const valid = source
        && trace.recordId
        && trace.tableId === source.tableId
        && targetIds.has(trace.recordId)
        && metadata.sourceRecordFingerprint === source.fingerprint
        && metadata.sourceEntityType === source.entity
        && !targetBySource.has(sourceId);
      if (!valid) {
        differences.push("发现无效、重复或无法绑定的 Source Trace");
        continue;
      }
      targetBySource.set(sourceId, trace.recordId!);
      validTargets += 1;
      if (source.entity === "CONTRACT") contracts += 1;
      else participants += 1;
    }
    for (const sourceId of expected.keys()) if (!targetBySource.has(sourceId)) differences.push("存在缺失 Source Trace 的 approved source row");
    return { contracts, participants, validTargets, targetBySource };
  }

  private resultFingerprints(
    preview: MigrationPreview,
    resolution: BusinessConfigurationResolution,
    contractRows: Array<{ id: string; data: unknown }>,
    participantRows: Array<{ id: string; data: unknown }>,
    relations: Array<{ sourceRecordId: string; targetRecordId: string }>,
    targetBySource: Map<string, string>,
    differences: string[],
  ): { expected: string; actual: string; matches: boolean } {
    const sourceByTarget = new Map([...targetBySource].map(([source, target]) => [target, source]));
    const contractById = new Map(contractRows.map((row) => [row.id, row]));
    const participantById = new Map(participantRows.map((row) => [row.id, row]));
    const relationsByParticipant = new Map<string, string[]>();
    for (const relation of relations) relationsByParticipant.set(relation.sourceRecordId, [...(relationsByParticipant.get(relation.sourceRecordId) ?? []), sourceByTarget.get(relation.targetRecordId) ?? "UNMAPPED"]);
    const expected = {
      contracts: preview.contracts.filter((row) => row.status === "READY").map((row) => ({ sourceRecordId: row.sourceRecordId, sourceRecordFingerprint: row.sourceRecordFingerprint, ...row.target })).sort((left, right) => left.sourceRecordId.localeCompare(right.sourceRecordId)),
      participants: preview.participants.filter((row) => row.status === "READY").map((row) => ({ sourceRecordId: row.sourceRecordId, sourceRecordFingerprint: row.sourceRecordFingerprint, ...row.target, matchedContractSourceRecordIds: [...row.matchedContractSourceRecordIds].sort() })).sort((left, right) => left.sourceRecordId.localeCompare(right.sourceRecordId)),
    };
    const actualContracts = preview.contracts.filter((row) => row.status === "READY").flatMap((source) => {
      const row = contractById.get(targetBySource.get(source.sourceRecordId) ?? "");
      if (!row) return [];
      const data = this.object(row.data);
      const fields = resolution.contracts.fields;
      return [{
        sourceRecordId: source.sourceRecordId,
        sourceRecordFingerprint: source.sourceRecordFingerprint,
        customerUnit: this.nullable(data[fields.customerUnit!.id]),
        standardName: this.nullable(data[fields.standardName!.id]),
        signedDate: this.nullable(data[fields.signedDate!.id]),
        contractAmount: this.nullable(data[fields.contractAmount!.id]),
        paidAmount: this.nullable(data[fields.paidAmount!.id]),
        contractContact: this.nullable(data[fields.contractContact!.id]),
        phone: this.nullable(data[fields.phone!.id]),
        email: this.nullable(data[fields.email!.id]),
        notes: this.nullable(data[fields.notes!.id]),
      }];
    }).sort((left, right) => left.sourceRecordId.localeCompare(right.sourceRecordId));
    const actualParticipants = preview.participants.filter((row) => row.status === "READY").flatMap((source) => {
      const targetId = targetBySource.get(source.sourceRecordId) ?? "";
      const row = participantById.get(targetId);
      if (!row) return [];
      const data = this.object(row.data);
      const fields = resolution.participants.fields;
      return [{
        sourceRecordId: source.sourceRecordId,
        sourceRecordFingerprint: source.sourceRecordFingerprint,
        standardName: this.nullable(data[fields.standardName!.id]),
        participantUnit: this.nullable(data[fields.participantUnit!.id]),
        participantOrder: this.nullable(data[fields.participantOrder!.id]),
        notes: this.nullable(data[fields.notes!.id]),
        matchedContractSourceRecordIds: [...(relationsByParticipant.get(targetId) ?? [])].sort(),
      }];
    }).sort((left, right) => left.sourceRecordId.localeCompare(right.sourceRecordId));
    if (actualContracts.length !== expected.contracts.length || actualParticipants.length !== expected.participants.length) differences.push("Result fingerprint projection 缺少 Source-bound Target Record");
    const expectedHash = this.sha(JSON.stringify(expected));
    const actualHash = this.sha(JSON.stringify({ contracts: actualContracts, participants: actualParticipants }));
    return { expected: expectedHash, actual: actualHash, matches: expectedHash === actualHash };
  }

  private async viewCounts(resolution: BusinessConfigurationResolution, admin: AuthUserDto): Promise<Record<string, number>> {
    const [contractViews, participantViews] = await Promise.all([this.views.list(resolution.contracts.id, admin), this.views.list(resolution.participants.id, admin)]);
    const byName = (views: GridViewDto[], name: string) => {
      const view = views.find((candidate) => candidate.name === name);
      if (!view) throw new Error(`MIGRATION_VIEW_NOT_FOUND:${name}`);
      return view;
    };
    const definitions = {
      contractAll: [resolution.contracts.id, byName(contractViews, "全部记录")],
      customer: [resolution.contracts.id, byName(contractViews, "客户管理")],
      contracts: [resolution.contracts.id, byName(contractViews, "合同管理")],
      participantAllDefault: [resolution.participants.id, byName(participantViews, "全部记录")],
      participantAll: [resolution.participants.id, byName(participantViews, "全部参编单位")],
      participantPreview: [resolution.participants.id, byName(participantViews, "标准参编情况预览")],
      signed: [resolution.participants.id, byName(participantViews, "已签约单位")],
      unsigned: [resolution.participants.id, byName(participantViews, "未签约单位")],
    } as const;
    const entries = await Promise.all(Object.entries(definitions).map(async ([key, [tableId, view]]) => [key, await this.queryViewTotal(tableId, view, admin)] as const));
    return Object.fromEntries(entries);
  }

  private async queryViewTotal(tableId: string, view: GridViewDto, admin: AuthUserDto): Promise<number> {
    return (await this.query.execute(tableId, {
      filterConjunction: view.config.filterConjunction,
      filters: view.filters.map((filter) => ({ fieldId: filter.fieldId, operator: filter.operator, ...(filter.value === undefined ? {} : { value: filter.value }) })),
      sorts: view.sorts.map((sort) => ({ fieldId: sort.fieldId, direction: sort.direction })),
      groups: view.groups.map((group) => ({ fieldId: group.fieldId, direction: group.direction })),
      limit: 200,
      offset: 0,
    }, admin)).total;
  }

  private summaryMatches(value: unknown, preview: MigrationPreview): boolean {
    const metadata = this.object(value);
    return metadata.eventType === SUMMARY_EVENT
      && metadata.migrationRunId === preview.migrationRunId
      && metadata.sourceFingerprint === preview.sourceFingerprint.sha256
      && metadata.mappingVersion === preview.mappingVersion
      && metadata.targetSchemaFingerprint === preview.targetSchemaFingerprint
      && metadata.resolutionFingerprint === preview.resolutionFingerprint
      && metadata.contractsMigrated === this.lock.counts.contracts
      && metadata.participationsMigrated === this.lock.counts.participants
      && metadata.relationsCreated === this.lock.counts.relations
      && metadata.testSkipped === this.lock.counts.testContracts
      && metadata.unknownSkipped === this.lock.counts.unknownContracts;
  }

  private hasSensitiveAuditMetadata(value: unknown): boolean {
    if (!value || typeof value !== "object") return false;
    if (Array.isArray(value)) return value.some((entry) => this.hasSensitiveAuditMetadata(entry));
    return Object.entries(value).some(([key, entry]) => /(?:contact|phone|email|raw|password|secret|databaseurl|storagepath)/iu.test(key) || this.hasSensitiveAuditMetadata(entry));
  }

  private async validateBackup(backup: FormalMigrationBackupEvidence): Promise<void> {
    const path = resolve(backup.path);
    if (!this.allowDisposableForTests) {
      const root = this.workspaceRoot(process.env.INIT_CWD ?? process.cwd());
      const allowed = `${resolve(root, "private/backups/legacy_migration")}${sep}`;
      if (!path.startsWith(allowed)) throw new Error("MIGRATION_BACKUP_PATH_INVALID");
    }
    const info = await stat(path);
    if (!info.isFile() || info.size <= 0 || info.size !== backup.size) throw new Error("MIGRATION_BACKUP_INVALID");
    if ((info.mode & 0o777) !== 0o600) throw new Error("MIGRATION_BACKUP_PERMISSIONS_INVALID");
    if (await this.fileSha256(path) !== backup.sha256 || !/^[a-f0-9]{64}$/u.test(backup.sha256)) throw new Error("MIGRATION_BACKUP_FINGERPRINT_MISMATCH");
    if (backup.restoreListStatus !== "PASS" || !["PASS", "NOT_RUN"].includes(backup.testRestoreStatus)) throw new Error("MIGRATION_BACKUP_VERIFICATION_REQUIRED");
  }

  private fileSha256(path: string): Promise<string> {
    return new Promise((resolveHash, reject) => {
      const hash = createHash("sha256");
      const stream = createReadStream(path);
      stream.on("error", reject);
      stream.on("data", (chunk) => hash.update(chunk));
      stream.on("end", () => resolveHash(hash.digest("hex")));
    });
  }

  private async adminUser(): Promise<AuthUserDto> {
    const row = await this.prisma.user.findFirstOrThrow({ where: { isAdmin: true, status: "active", deletedAt: null } });
    return { id: row.id, username: row.username, displayName: row.displayName, isAdmin: true, mustChangePassword: false };
  }

  private workspaceRoot(start: string): string {
    let current = resolve(start);
    while (true) {
      if (existsSync(resolve(current, "pnpm-workspace.yaml"))) return current;
      const parent = dirname(current);
      if (parent === current) throw new Error("WORKSPACE_ROOT_NOT_FOUND");
      current = parent;
    }
  }

  private compact(value: Record<string, JsonValue | undefined>): Record<string, JsonValue> {
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, JsonValue] => entry[1] !== undefined && entry[1] !== null));
  }
  private object(value: unknown): Record<string, unknown> { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; }
  private text(value: unknown): string { return typeof value === "string" ? value : ""; }
  private nullable(value: unknown): JsonValue { return value === undefined ? null : value as JsonValue; }
  private dateOrder(value: string | null): number { return value ? Date.parse(value) : Number.POSITIVE_INFINITY; }
  private sha(value: string): string { return createHash("sha256").update(value).digest("hex"); }
}
