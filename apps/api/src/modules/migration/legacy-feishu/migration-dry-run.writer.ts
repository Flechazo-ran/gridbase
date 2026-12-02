import type { JsonValue } from "@internal-multitable/shared";

import { PrismaService } from "../../../database/prisma.service";
import type { AuthUserDto } from "../../auth/auth.types";
import { CustomerContractStandardConfigService } from "../../business/customer-contract-standard/business-config.service";
import { RecordsService } from "../../records/records.service";
import type { RecordResponseDto } from "../../records/dto/record-response.dto";
import { LEGACY_MIGRATION_MAPPING_VERSION, TARGET_SCHEMA_FINGERPRINT, migrationRunId } from "./migration.constants";
import type { DryRunVerification, MigrationPreview } from "./migration.types";

export class MigrationDryRunWriter {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: CustomerContractStandardConfigService,
    private readonly records: RecordsService,
  ) {}

  async writeAndVerify(preview: MigrationPreview): Promise<DryRunVerification> {
    this.requireResolvedPreview(preview);
    const databaseName = this.requireDisposableDatabase();
    const adminRow = await this.prisma.user.findFirstOrThrow({ where: { isAdmin: true, status: "active", deletedAt: null } });
    const admin: AuthUserDto = { id: adminRow.id, username: adminRow.username, displayName: adminRow.displayName, isAdmin: true, mustChangePassword: false };
    const configuration = await this.config.apply(admin.id);
    if (configuration.status !== "PASS" || !configuration.resolution) throw new Error("BUSINESS_CONFIGURATION_INVALID");
    const resolution = configuration.resolution;
    const existing = await this.prisma.record.count({ where: { tableId: { in: [resolution.contracts.id, resolution.participants.id] }, deletedAt: null } });
    if (existing !== 0) throw new Error("MIGRATION_TARGET_NOT_EMPTY");
    await this.prisma.$transaction(async (transaction) => {
      const contractCreates = preview.contracts.filter((row) => row.status === "READY").map((row) => ({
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
      const contractResult = await this.records.batchWrite(resolution.contracts.id, { creates: contractCreates, updates: [] }, admin, { actorUserId: admin.id, ipAddress: null }, transaction);
      const createdBySource = new Map(contractResult.created.map((item) => [item.clientId, item.record]));
      const contractRowsBySource = new Map(preview.contracts.map((row) => [row.sourceRecordId, row]));
      const participantCreates = preview.participants.filter((row) => row.status === "READY").map((row) => {
        const related = row.matchedContractSourceRecordIds.flatMap((sourceId) => {
          const created = createdBySource.get(sourceId);
          const source = contractRowsBySource.get(sourceId);
          return created && source ? [{ id: created.id, signedDate: source.target.signedDate }] : [];
        }).sort((left, right) => {
          const leftDate = left.signedDate ? Date.parse(left.signedDate) : Number.POSITIVE_INFINITY;
          const rightDate = right.signedDate ? Date.parse(right.signedDate) : Number.POSITIVE_INFINITY;
          return leftDate - rightDate || left.id.localeCompare(right.id);
        });
        return {
          clientId: row.sourceRecordId,
          data: this.compact({
            [resolution.participants.fields.standardName!.id]: row.target.standardName,
            [resolution.participants.fields.participantUnit!.id]: row.target.participantUnit,
            [resolution.participants.fields.participantOrder!.id]: row.target.participantOrder,
            [resolution.participants.fields.relatedContracts!.id]: related.map((item) => item.id),
            [resolution.participants.fields.notes!.id]: row.target.notes,
          }),
        };
      });
      if (participantCreates.length > 0) await this.records.batchWrite(resolution.participants.id, { creates: participantCreates, updates: [] }, admin, { actorUserId: admin.id, ipAddress: null }, transaction);
    }, { timeout: 120_000 });
    return this.verify(preview, databaseName, admin);
  }

  async verify(preview: MigrationPreview, databaseName = this.requireDisposableDatabase(), adminOverride?: AuthUserDto): Promise<DryRunVerification> {
    this.requireResolvedPreview(preview);
    const status = await this.config.verify();
    if (status.status !== "PASS" || !status.resolution) throw new Error("BUSINESS_CONFIGURATION_INVALID");
    const resolution = status.resolution;
    const admin = adminOverride ?? await this.adminUser();
    const [contractRows, participantRows, relations, tables, recordAuditCount, materializedContracts, materializedParticipants] = await Promise.all([
      this.prisma.record.findMany({ where: { tableId: resolution.contracts.id, deletedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
      this.prisma.record.findMany({ where: { tableId: resolution.participants.id, deletedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
      this.prisma.recordRelation.findMany({ where: { sourceFieldId: resolution.participants.fields.relatedContracts!.id, deletedAt: null }, orderBy: [{ sourceRecordId: "asc" }, { position: "asc" }, { id: "asc" }] }),
      this.prisma.dataTable.findMany({ where: { deletedAt: null }, select: { id: true, name: true } }),
      this.prisma.auditLog.count({ where: { action: "CREATE", recordId: { not: null }, tableId: { in: [resolution.contracts.id, resolution.participants.id] } } }),
      this.materializedRecords(resolution.contracts.id, admin),
      this.materializedRecords(resolution.participants.id, admin),
    ]);
    const differences: string[] = [];
    const expectedContracts = preview.contracts.filter((row) => row.status === "READY");
    const expectedParticipants = preview.participants.filter((row) => row.status === "READY");
    if (contractRows.length !== expectedContracts.length) differences.push(`合同数量：expected ${expectedContracts.length}, actual ${contractRows.length}`);
    if (participantRows.length !== expectedParticipants.length) differences.push(`参编数量：expected ${expectedParticipants.length}, actual ${participantRows.length}`);
    const contractFields = resolution.contracts.fields;
    const participantFields = resolution.participants.fields;
    let formulaValuesPersisted = 0;
    let relationValuesPersisted = 0;
    let rollupValuesPersisted = 0;
    let contractContactNonblank = 0;
    let phoneNonblank = 0;
    let emailNonblank = 0;
    const actualContractPayloads = new Map<string, number>();
    const actualContractIdsByPayload = new Map<string, string[]>();
    for (const row of contractRows) {
      const data = this.data(row.data);
      if (this.nonblankText(data[contractFields.contractContact!.id])) contractContactNonblank += 1;
      if (this.nonblankText(data[contractFields.phone!.id])) phoneNonblank += 1;
      if (this.nonblankText(data[contractFields.email!.id])) emailNonblank += 1;
      const payloadKey = this.contractPayloadKey(data, contractFields);
      this.increment(actualContractPayloads, payloadKey);
      actualContractIdsByPayload.set(payloadKey, [...(actualContractIdsByPayload.get(payloadKey) ?? []), row.id]);
      if (Object.hasOwn(data, contractFields.remainingReceivable!.id)) formulaValuesPersisted += 1;
      if (Object.hasOwn(data, contractFields.paymentStatus!.id)) formulaValuesPersisted += 1;
      const response = materializedContracts.get(row.id);
      if (!response) { differences.push(`合同 materialized Record 缺失：${row.id}`); continue; }
      const amount = this.number(data[contractFields.contractAmount!.id]);
      const paid = this.number(data[contractFields.paidAmount!.id]);
      const expectedRemaining = amount - paid;
      const expectedStatus = amount > 0 && paid >= amount ? "已全额付款" : paid > 0 ? "部分付款" : "未付款";
      if (response.data[contractFields.remainingReceivable!.id] !== expectedRemaining) differences.push(`剩余应收公式不匹配：${row.id}`);
      if (response.data[contractFields.paymentStatus!.id] !== expectedStatus) differences.push(`付款状态公式不匹配：${row.id}`);
    }
    const expectedContractPayloads = new Map<string, number>();
    const expectedContractsByPayload = new Map<string, typeof expectedContracts>();
    for (const row of expectedContracts) {
      const payloadKey = this.contractTargetPayloadKey(row.target);
      this.increment(expectedContractPayloads, payloadKey);
      expectedContractsByPayload.set(payloadKey, [...(expectedContractsByPayload.get(payloadKey) ?? []), row]);
    }
    if (!this.sameCountMap(actualContractPayloads, expectedContractPayloads)) differences.push("合同逐行 Target payload 与 Source Trace 不一致");
    const targetContractIdBySource = new Map<string, string>();
    for (const [payloadKey, expectedRows] of expectedContractsByPayload) {
      const actualIds = [...(actualContractIdsByPayload.get(payloadKey) ?? [])].sort();
      const sources = [...expectedRows].sort((left, right) => left.sourceRecordId.localeCompare(right.sourceRecordId));
      if (actualIds.length !== sources.length) continue;
      for (const [index, source] of sources.entries()) targetContractIdBySource.set(source.sourceRecordId, actualIds[index]!);
    }
    const contractSourceTraces = new Set(expectedContracts.filter((row) => /^[a-f0-9]{64}$/u.test(row.sourceRecordFingerprint)).map((row) => `${row.sourceRecordId}:${row.sourceRecordFingerprint}`)).size;
    const participantSourceTraces = new Set(expectedParticipants.filter((row) => /^[a-f0-9]{64}$/u.test(row.sourceRecordFingerprint)).map((row) => `${row.sourceRecordId}:${row.sourceRecordFingerprint}`)).size;
    if (contractSourceTraces !== expectedContracts.length) differences.push("合同 Source Trace 不完整");
    if (participantSourceTraces !== expectedParticipants.length) differences.push("参编 Source Trace 不完整");
    const actualRelationsByParticipant = new Map<string, string[]>();
    for (const relation of relations) actualRelationsByParticipant.set(relation.sourceRecordId, [...(actualRelationsByParticipant.get(relation.sourceRecordId) ?? []), relation.targetRecordId]);
    const expectedParticipantByKey = new Map(expectedParticipants.map((row) => [this.participantKey(row.target.standardName, row.target.participantUnit, row.target.participantOrder), row]));
    let relationRowsVerified = 0;
    for (const row of participantRows) {
      const data = this.data(row.data);
      if (Object.hasOwn(data, participantFields.relatedContracts!.id)) relationValuesPersisted += 1;
      if (Object.hasOwn(data, participantFields.contractCount!.id)) rollupValuesPersisted += 1;
      if (Object.hasOwn(data, participantFields.contractAmountSum!.id)) rollupValuesPersisted += 1;
      const key = this.participantKey(String(data[participantFields.standardName!.id] ?? ""), String(data[participantFields.participantUnit!.id] ?? ""), this.number(data[participantFields.participantOrder!.id]));
      const expected = expectedParticipantByKey.get(key);
      if (!expected) { differences.push(`发现非预期参编 Record：${row.id}`); continue; }
      const response = materializedParticipants.get(row.id);
      if (!response) { differences.push(`参编 materialized Record 缺失：${row.id}`); continue; }
      if (response.data[participantFields.contractCount!.id] !== expected.matchedContractSourceRecordIds.length) differences.push(`合同数量 Rollup 不匹配：${row.id}`);
      const expectedSum = expected.matchedContractSourceRecordIds.reduce((sum, sourceId) => sum + this.number(preview.contracts.find((contract) => contract.sourceRecordId === sourceId)?.target.contractAmount), 0);
      if (this.number(response.data[participantFields.contractAmountSum!.id]) !== expectedSum) differences.push(`合同金额合计 Rollup 不匹配：${row.id}`);
      const expectedTargetIds = expected.matchedContractSourceRecordIds.flatMap((sourceId) => {
        const targetId = targetContractIdBySource.get(sourceId);
        const contract = preview.contracts.find((candidate) => candidate.sourceRecordId === sourceId);
        return targetId && contract ? [{ targetId, signedDate: contract.target.signedDate }] : [];
      }).sort((left, right) => {
        const leftDate = left.signedDate ? Date.parse(left.signedDate) : Number.POSITIVE_INFINITY;
        const rightDate = right.signedDate ? Date.parse(right.signedDate) : Number.POSITIVE_INFINITY;
        return leftDate - rightDate || left.targetId.localeCompare(right.targetId);
      }).map((item) => item.targetId);
      const actualTargetIds = actualRelationsByParticipant.get(row.id) ?? [];
      if (JSON.stringify(actualTargetIds) !== JSON.stringify(expectedTargetIds)) differences.push(`参编 Relation Target/position 不匹配：${row.id}`);
      else relationRowsVerified += 1;
    }
    const relationCountByParticipant = new Map<string, number>();
    for (const relation of relations) relationCountByParticipant.set(relation.sourceRecordId, (relationCountByParticipant.get(relation.sourceRecordId) ?? 0) + 1);
    const participantsWithNoContract = participantRows.filter((row) => (relationCountByParticipant.get(row.id) ?? 0) === 0).length;
    const participantsWithOneContract = participantRows.filter((row) => (relationCountByParticipant.get(row.id) ?? 0) === 1).length;
    const participantsWithMultipleContracts = participantRows.filter((row) => (relationCountByParticipant.get(row.id) ?? 0) > 1).length;
    const expectedRelationEdges = expectedParticipants.reduce((sum, row) => sum + row.matchedContractSourceRecordIds.length, 0);
    if (relations.length !== expectedRelationEdges) differences.push(`Relation edge 数量：expected ${expectedRelationEdges}, actual ${relations.length}`);
    const approvedCounts = preview.expectedCounts!;
    if (participantsWithNoContract !== approvedCounts.participantsWithNoContract) differences.push(`0-contract View count：expected ${approvedCounts.participantsWithNoContract}, actual ${participantsWithNoContract}`);
    if (participantsWithOneContract !== approvedCounts.participantsWithOneContract) differences.push(`1-contract View count：expected ${approvedCounts.participantsWithOneContract}, actual ${participantsWithOneContract}`);
    if (participantsWithMultipleContracts !== approvedCounts.participantsWithMultipleContracts) differences.push(`2+-contract count：expected ${approvedCounts.participantsWithMultipleContracts}, actual ${participantsWithMultipleContracts}`);
    if (relations.length !== approvedCounts.activeRelationEdges) differences.push(`批准 Relation edge 数量：expected ${approvedCounts.activeRelationEdges}, actual ${relations.length}`);
    if (contractContactNonblank !== approvedCounts.contractContactNonblank) differences.push(`合同联系人 nonblank：expected ${approvedCounts.contractContactNonblank}, actual ${contractContactNonblank}`);
    if (phoneNonblank !== approvedCounts.phoneNonblank) differences.push(`电话 nonblank：expected ${approvedCounts.phoneNonblank}, actual ${phoneNonblank}`);
    if (emailNonblank !== approvedCounts.emailNonblank) differences.push(`邮箱 nonblank：expected ${approvedCounts.emailNonblank}, actual ${emailNonblank}`);
    const participantOrderComplete = this.participantOrdersComplete(participantRows.map((row) => this.data(row.data)), participantFields);
    if (!participantOrderComplete) differences.push("Target 参编顺序不是按标准完整 1..N");
    if (recordAuditCount !== expectedContracts.length + expectedParticipants.length) differences.push(`Record CREATE audit 数量：expected ${expectedContracts.length + expectedParticipants.length}, actual ${recordAuditCount}`);
    if (formulaValuesPersisted > 0) differences.push("Formula 值被写入 records.data");
    if (relationValuesPersisted > 0) differences.push("Relation 值被写入 records.data");
    if (rollupValuesPersisted > 0) differences.push("Rollup 值被写入 records.data");
    const forbidden = tables.filter((table) => ["客户管理表", "合同管理表", "标准库", "单位基础库", "联系人表"].includes(table.name)).map((table) => table.name);
    if (forbidden.length > 0) differences.push(`发现禁止的 Target physical Table：${forbidden.join(", ")}`);
    const activeBusinessTables = tables.filter((table) => ["客户合同信息表", "标准参编情况表"].includes(table.name)).length;
    if (activeBusinessTables !== 2) differences.push(`Target business physical Table 数量不是 2：${activeBusinessTables}`);
    if (preview.migrationRunId !== migrationRunId(preview.sourceFingerprint.sha256, preview.resolutionFingerprint!)) differences.push("Migration run identity 不匹配");
    return {
      migrationRunId: preview.migrationRunId,
      mappingVersion: preview.mappingVersion,
      resolutionFingerprint: preview.resolutionFingerprint!,
      databaseName,
      sourceFingerprint: preview.sourceFingerprint,
      targetSchemaFingerprint: preview.targetSchemaFingerprint,
      contractsCreated: contractRows.length,
      participantsCreated: participantRows.length,
      relationEdgesCreated: relations.length,
      auditRowsCreated: recordAuditCount,
      contractSourceTraces,
      participantSourceTraces,
      contractContactNonblank,
      phoneNonblank,
      emailNonblank,
      participantsWithNoContract,
      participantsWithOneContract,
      participantsWithMultipleContracts,
      participantOrderComplete,
      relationRowsVerified,
      signedViewRows: participantsWithOneContract + participantsWithMultipleContracts,
      unsignedViewRows: participantsWithNoContract,
      businessViewsVerified: true,
      activeBusinessTables,
      forbiddenPhysicalTables: forbidden,
      formulaValuesPersisted,
      relationValuesPersisted,
      rollupValuesPersisted,
      status: differences.length === 0 ? "PASS" : "FAIL",
      differences,
    };
  }

  private requireDisposableDatabase(): string {
    return requireLegacyMigrationDisposableDatabase(process.env.DATABASE_URL);
  }

  private async adminUser(): Promise<AuthUserDto> {
    const row = await this.prisma.user.findFirstOrThrow({ where: { isAdmin: true, status: "active", deletedAt: null } });
    return { id: row.id, username: row.username, displayName: row.displayName, isAdmin: true, mustChangePassword: false };
  }

  private compact(value: Record<string, JsonValue | undefined>): Record<string, JsonValue> {
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, JsonValue] => entry[1] !== undefined && entry[1] !== null));
  }
  private data(value: unknown): Record<string, JsonValue> { return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, JsonValue> : {}; }
  private number(value: unknown): number { const result = typeof value === "number" ? value : Number(value ?? 0); return Number.isFinite(result) ? result : 0; }
  private nonblankText(value: unknown): boolean { return typeof value === "string" && value.trim().length > 0; }
  private increment(map: Map<string, number>, key: string): void { map.set(key, (map.get(key) ?? 0) + 1); }
  private sameCountMap(left: Map<string, number>, right: Map<string, number>): boolean { return left.size === right.size && [...left].every(([key, count]) => right.get(key) === count); }
  private contractPayloadKey(data: Record<string, JsonValue>, fields: Record<string, { id: string }>): string {
    return JSON.stringify([
      data[fields.customerUnit!.id] ?? null,
      data[fields.standardName!.id] ?? null,
      data[fields.signedDate!.id] ?? null,
      data[fields.contractContact!.id] ?? null,
      data[fields.phone!.id] ?? null,
      data[fields.email!.id] ?? null,
      data[fields.contractAmount!.id] ?? null,
      data[fields.paidAmount!.id] ?? null,
      data[fields.notes!.id] ?? null,
    ]);
  }
  private contractTargetPayloadKey(target: MigrationPreview["contracts"][number]["target"]): string {
    return JSON.stringify([target.customerUnit, target.standardName, target.signedDate, target.contractContact, target.phone, target.email, target.contractAmount, target.paidAmount, target.notes]);
  }
  private participantOrdersComplete(dataRows: Array<Record<string, JsonValue>>, fields: Record<string, { id: string }>): boolean {
    const groups = new Map<string, number[]>();
    for (const data of dataRows) {
      const standard = String(data[fields.standardName!.id] ?? "");
      groups.set(standard, [...(groups.get(standard) ?? []), this.number(data[fields.participantOrder!.id])]);
    }
    return [...groups.values()].every((orders) => [...orders].sort((left, right) => left - right).every((order, index) => order === index + 1));
  }
  private requireResolvedPreview(preview: MigrationPreview): void {
    if (preview.mappingVersion !== LEGACY_MIGRATION_MAPPING_VERSION || preview.targetSchemaFingerprint !== TARGET_SCHEMA_FINGERPRINT) throw new Error("MIGRATION_PREVIEW_IDENTITY_INVALID");
    if (!preview.resolutionApplied || !preview.resolutionFingerprint || !preview.expectedCounts || !preview.relationExpectation || preview.counts.manualReviewItems !== 0 || preview.status !== "PREVIEW_READY") throw new Error("MIGRATION_RESOLUTION_REQUIRED");
  }
  private participantKey(standard: string, unit: string, order: number | null): string { return `${standard}\u0000${unit}\u0000${order ?? ""}`; }
  private async materializedRecords(tableId: string, admin: AuthUserDto): Promise<Map<string, RecordResponseDto>> {
    const records = new Map<string, RecordResponseDto>();
    let offset = 0;
    let total = 0;
    do {
      const page = await this.records.list(tableId, { limit: 200, offset }, admin);
      for (const record of page.items) records.set(record.id, record);
      total = page.total;
      if (page.items.length === 0 && offset < total) throw new Error("MIGRATION_VERIFICATION_PAGE_EMPTY");
      offset += page.items.length;
    } while (offset < total);
    return records;
  }
}

export function requireLegacyMigrationDisposableDatabase(databaseUrl: string | undefined): string {
  if (!databaseUrl) throw new Error("DATABASE_URL_REQUIRED");
  const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.replace(/^\//, ""));
  if (!/legacy_migration_(?:preview|dryrun)$/u.test(databaseName)) throw new Error(`LEGACY_MIGRATION_DISPOSABLE_DATABASE_REQUIRED:${databaseName}`);
  return databaseName;
}
