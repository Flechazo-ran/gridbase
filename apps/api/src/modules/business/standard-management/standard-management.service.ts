import { createHash, randomUUID } from "node:crypto";

import { HttpStatus, Injectable } from "@nestjs/common";

import { AGGREGATE_SORT_KEYS, type AggregateSortKey, type JsonValue, type RecordListResponse, type RelationDisplayState } from "@internal-multitable/shared";

import { ApiException } from "../../../common/api.exception";
import { normalizeBusinessRelationText } from "../../../business/business-relation-matching";
import { PrismaService } from "../../../database/prisma.service";
import type { Prisma } from "../../../generated/prisma/client";
import type { AuthUserDto } from "../../auth/auth.types";
import { AttachmentMaterializerService } from "../../attachments/attachment-materializer.service";
import { AttachmentStorageService } from "../../attachments/attachment-storage.service";
import type { AdminActionContext } from "../../users/users.service";
import { PermissionService } from "../../permissions/permissions.service";
import type { RecordField } from "../../records/records.repository";

export const STANDARD_MANAGEMENT_TABLES = {
  contracts: "客户合同信息总表",
  customers: "客户管理表",
  contractManagement: "合同管理表",
  standards: "标准库",
  units: "单位信息库",
  participantImports: "参编名单导入表",
} as const;

const DERIVED_TABLE_NAMES = new Set<string>([
  STANDARD_MANAGEMENT_TABLES.customers,
  STANDARD_MANAGEMENT_TABLES.contractManagement,
]);

const DERIVED_EDITABLE_SOURCE_FIELDS = new Map<string, string>([
  ["客户单位", "客户单位"],
  ["标准名称", "标准名称"],
  ["负责人", "负责人"],
  ["合同金额", "合同金额"],
  ["已支付金额", "累计到账金额"],
  ["签订时间", "签约日期"],
  ["备注", "备注"],
]);

export interface DerivedCellMutation {
  sourceTableId: string;
  sourceFieldId: string;
}

interface DerivedQuery {
  search?: string;
  filterConjunction?: string;
  filters?: unknown[];
  sorts?: unknown[];
  groups?: unknown[];
  aggregateSort?: unknown;
  limit: number;
  offset: number;
}

interface DerivedSort {
  fieldId: string;
  direction: "asc" | "desc";
}

interface DerivedRow {
  id: string;
  tableId: string;
  data: Record<string, JsonValue>;
  version: number;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  relationDisplay?: Record<string, RelationDisplayState>;
  sourceContracts?: Array<{ recordId: string; version: number }>;
}

interface FactRow {
  record: {
    id: string;
    data: Prisma.JsonValue;
    version: bigint;
    createdById: string | null;
    updatedById: string | null;
    createdAt: Date;
    updatedAt: Date;
  };
  data: Record<string, JsonValue>;
  relationDisplay: Record<string, RelationDisplayState>;
  searchAliases: string[];
}

interface LoadedFacts {
  facts: FactRow[];
  fields: Array<{
    id: string;
    name: string;
    fieldType: string;
    config: Prisma.JsonValue;
    options: Array<{ id: string; label: string; color: string | null; position: number; createdAt: Date; deletedAt: Date | null }>;
  }>;
  canViewAttachments: boolean;
}

export interface StandardBusinessDetail {
  standard: { id: string; name: string; code: string | null; type: string | null; status: string | null; notes: string | null };
  list: { status: "NOT_IMPORTED" | "IMPORTED"; currentVersion: number; importedAt: Date | null; importedBy: string | null };
  stats: { participantCount: number; exceptionCount: number; contractCount: number; contractAmount: number; receivedAmount: number; remainingAmount: number };
  participants: Array<{ participantKey: string; name: string; originalOrder: number | null; status: "已参编已签合同" | "已参编未签合同" }>;
  exceptions: Array<{ unitId: string; name: string; abbreviation: string | null; contracts: Array<{ id: string; signedDate: string | null; amount: number; received: number; remaining: number }> }>;
  canEdit: boolean;
}

export const CONTRACT_PARTICIPANT_STATUS = {
  participating: "已签合同且已参编",
  missing: "已签合同但未列入参编名单",
} as const;

export function contractParticipantStatus(
  participantPairs: ReadonlySet<string>,
  standardId: string | null,
  participantName: string | null,
): (typeof CONTRACT_PARTICIPANT_STATUS)[keyof typeof CONTRACT_PARTICIPANT_STATUS] {
  return standardId && participantName && participantPairs.has(participantPairKey(standardId, participantName))
    ? CONTRACT_PARTICIPANT_STATUS.participating
    : CONTRACT_PARTICIPANT_STATUS.missing;
}

export function participantPairKey(standardId: string, participantName: string): string {
  return `${standardId}:${normalizeBusinessRelationText(participantName)}`;
}

/**
 * Participant-list names are the business fact. The stored key is an index/cache
 * and may have been produced by an older normalizer, so derive comparison keys
 * from the persisted name at every read boundary.
 */
export function participantMemberKey(member: { participantName: string }): string {
  return normalizeBusinessRelationText(member.participantName);
}

export interface ParticipantStatusSummary {
  participantCount: number;
  signedParticipantCount: number;
  unsignedParticipantCount: number;
  contractOnlyCount: number;
}

/** Counts each participant/contract unit once, using names as the only bridge. */
export function summarizeParticipantStatuses(
  participantNames: readonly string[],
  contractUnitNames: readonly string[],
): ParticipantStatusSummary {
  const participantKeys = new Set(participantNames.map(normalizeBusinessRelationText).filter(Boolean));
  const contractKeys = new Set(contractUnitNames.map(normalizeBusinessRelationText).filter(Boolean));
  const signedParticipantCount = [...participantKeys].filter((key) => contractKeys.has(key)).length;
  return {
    participantCount: participantKeys.size,
    signedParticipantCount,
    unsignedParticipantCount: participantKeys.size - signedParticipantCount,
    contractOnlyCount: [...contractKeys].filter((key) => !participantKeys.has(key)).length,
  };
}

type DatabaseClient = Prisma.TransactionClient | PrismaService;

function object(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function jsonObject(value: Prisma.JsonValue): Record<string, JsonValue> {
  return object(value) as Record<string, JsonValue>;
}

function numeric(value: JsonValue | undefined): number {
  const result = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isFinite(result) ? result : 0;
}

export function reconcileParticipantUnitIds(participantIds: string[], contractUnitIds: string[]) {
  const participants = [...new Set(participantIds)];
  const contracted = [...new Set(contractUnitIds)];
  const participantSet = new Set(participants);
  const contractedSet = new Set(contracted);
  return {
    signedParticipantIds: participants.filter((id) => contractedSet.has(id)),
    unsignedParticipantIds: participants.filter((id) => !contractedSet.has(id)),
    contractWithoutParticipantIds: contracted.filter((id) => !participantSet.has(id)),
  };
}

export interface ContractCalculationField {
  id: string;
  name: string;
  options: Array<{ id: string; label: string; deletedAt: Date | null }>;
}

/** Applies the same server-side contract derivations used by Record create/update. */
export function applyContractCalculations(
  tableName: string,
  fields: ContractCalculationField[],
  data: Record<string, JsonValue>,
): Record<string, JsonValue> {
  if (tableName !== STANDARD_MANAGEMENT_TABLES.contracts) return data;
  const byName = new Map(fields.map((field) => [field.name, field]));
  const amountField = byName.get("合同金额");
  const receivedField = byName.get("累计到账金额");
  const remainingField = byName.get("剩余应收");
  const statusField = byName.get("付款状态");
  if (!amountField || !receivedField || !remainingField || !statusField) return data;

  const internalIdField = byName.get("系统记录标识");
  if (internalIdField && !Object.prototype.hasOwnProperty.call(data, internalIdField.id)) {
    data[internalIdField.id] = `HT-${randomUUID()}`;
  }

  const amount = numeric(data[amountField.id]);
  const received = numeric(data[receivedField.id]);
  if (received > amount) {
    throw new ApiException(
      HttpStatus.BAD_REQUEST,
      "CONTRACT_RECEIVED_AMOUNT_EXCEEDS_AMOUNT",
      "累计到账金额不能超过合同金额",
      { contractAmount: amount, receivedAmount: received },
    );
  }
  const remaining = Math.max(0, amount - received);
  data[remainingField.id] = remaining;
  const statusLabel = received <= 0 ? "未付款" : received < amount ? "部分付款" : "已付清";
  const option = statusField.options.find((candidate) => candidate.label === statusLabel && candidate.deletedAt === null);
  if (!option) {
    throw new ApiException(
      HttpStatus.CONFLICT,
      "BUSINESS_CONFIGURATION_INVALID",
      `付款状态缺少选项：${statusLabel}`,
    );
  }
  data[statusField.id] = option.id;
  return data;
}

@Injectable()
export class StandardManagementService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly permissions: PermissionService,
    private readonly attachments?: AttachmentMaterializerService,
    private readonly attachmentStorage?: AttachmentStorageService,
  ) {}

  async materializeContractParticipantStatuses(
    records: Array<{ id: string; tableId: string }>,
    fields: RecordField[],
  ): Promise<Map<string, string>> {
    if (records.length === 0) return new Map();
    const table = await this.prisma.dataTable.findFirst({
      where: { id: records[0]!.tableId, name: STANDARD_MANAGEMENT_TABLES.contracts, deletedAt: null },
      select: { id: true },
    });
    if (!table) return new Map();
    const byName = new Map(fields.map((field) => [field.name, field]));
    const unitField = byName.get("客户单位");
    const standardField = byName.get("标准名称");
    const statusField = byName.get("参编状态");
    if (!unitField || !standardField || !statusField) return new Map();
    const recordIds = records.map((record) => record.id);
    const contractEdges = await this.prisma.recordRelation.findMany({
      where: {
        sourceRecordId: { in: recordIds },
        sourceFieldId: { in: [unitField.id, standardField.id] },
        deletedAt: null,
      },
      select: { sourceRecordId: true, sourceFieldId: true, targetRecordId: true },
    });
    const standardIds = [...new Set(contractEdges.filter((edge) => edge.sourceFieldId === standardField.id).map((edge) => edge.targetRecordId))];
    const unitIds = [...new Set(contractEdges.filter((edge) => edge.sourceFieldId === unitField.id).map((edge) => edge.targetRecordId))];
    const [currentVersions, unitsTable] = await Promise.all([
      this.prisma.participantListVersion.findMany({
        where: { isCurrent: true, standardId: { in: standardIds } },
        select: { standardId: true, members: { select: { participantName: true } } },
      }),
      this.prisma.dataTable.findFirst({ where: { name: STANDARD_MANAGEMENT_TABLES.units, deletedAt: null }, select: { id: true, primaryFieldId: true } }),
    ]);
    const unitRows = unitsTable && unitIds.length > 0
      ? await this.prisma.record.findMany({ where: { id: { in: unitIds }, tableId: unitsTable.id, deletedAt: null }, select: { id: true, data: true } })
      : [];
    const unitNameById = new Map(unitRows.flatMap((unit) => {
      const name = unitsTable?.primaryFieldId ? jsonObject(unit.data)[unitsTable.primaryFieldId] : null;
      return typeof name === "string" && name.trim() ? [[unit.id, name] as const] : [];
    }));
    const participantPairs = new Set((currentVersions ?? []).flatMap((version) => version.members.map((member) => participantPairKey(version.standardId, member.participantName))));
    const optionByLabel = new Map(statusField.options.filter((option) => option.deletedAt === null).map((option) => [option.label, option.id]));
    const result = new Map<string, string>();
    for (const record of records) {
      const standardId = contractEdges.find((edge) => edge.sourceRecordId === record.id && edge.sourceFieldId === standardField.id)?.targetRecordId ?? null;
      const unitId = contractEdges.find((edge) => edge.sourceRecordId === record.id && edge.sourceFieldId === unitField.id)?.targetRecordId ?? null;
      const label = contractParticipantStatus(participantPairs, standardId, unitId ? unitNameById.get(unitId) ?? null : null);
      const optionId = optionByLabel.get(label);
      if (optionId) result.set(record.id, optionId);
    }
    return result;
  }

  isDerivedTableName(name: string): boolean {
    return DERIVED_TABLE_NAMES.has(name);
  }

  assertMutableTableName(name: string): void {
    if (!this.isDerivedTableName(name)) return;
    throw new ApiException(
      HttpStatus.CONFLICT,
      "DERIVED_TABLE_READ_ONLY",
      `${name}是派生业务表，不能独立新增、修改、删除或导入数据`,
      { tableName: name, sourceTable: STANDARD_MANAGEMENT_TABLES.contracts },
    );
  }

  async resolveDerivedCellMutation(derivedTableId: string, derivedFieldId: string): Promise<DerivedCellMutation>;
  async resolveDerivedCellMutation(
    derivedTableId: string,
    derivedRecordId: string,
    derivedFieldId: string,
    user: AuthUserDto,
    client?: DatabaseClient,
  ): Promise<DerivedCellMutation & { sourceRecordId: string; sourceVersion: number }>;
  async resolveDerivedCellMutation(
    derivedTableId: string,
    derivedRecordIdOrFieldId: string,
    derivedFieldId?: string,
    user?: AuthUserDto,
    client: DatabaseClient = this.prisma,
  ): Promise<DerivedCellMutation | (DerivedCellMutation & { sourceRecordId: string; sourceVersion: number })> {
    const legacyLookup = derivedFieldId === undefined;
    const resolvedFieldId = derivedFieldId ?? derivedRecordIdOrFieldId;
    const derivedTable = await client.dataTable.findFirst({
      where: { id: derivedTableId, deletedAt: null },
      select: { id: true, name: true },
    });
    if (!derivedTable || !this.isDerivedTableName(derivedTable.name)) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "DERIVED_TABLE_REQUIRED", "当前数据表不是可编辑的派生业务表");
    }
    const derivedField = await client.dataField.findFirst({
      where: { id: resolvedFieldId, tableId: derivedTableId, deletedAt: null },
      select: { name: true },
    });
    const sourceFieldName = derivedField ? DERIVED_EDITABLE_SOURCE_FIELDS.get(derivedField.name) : undefined;
    if (!sourceFieldName) {
      throw new ApiException(HttpStatus.CONFLICT, "DERIVED_FIELD_READ_ONLY", "该派生字段为只读字段");
    }
    const sourceTable = await client.dataTable.findFirst({
      where: { name: STANDARD_MANAGEMENT_TABLES.contracts, deletedAt: null },
      select: { id: true },
    });
    const sourceField = sourceTable && await client.dataField.findFirst({
      where: { tableId: sourceTable.id, name: sourceFieldName, deletedAt: null },
      select: { id: true },
    });
    if (!sourceTable || !sourceField) {
      throw new ApiException(HttpStatus.CONFLICT, "BUSINESS_CONFIGURATION_INVALID", "事实合同字段配置不完整");
    }
    if (legacyLookup) {
      return { sourceTableId: sourceTable.id, sourceFieldId: sourceField.id };
    }
    const fields = await client.dataField.findMany({
      where: { tableId: derivedTableId, deletedAt: null },
      include: { options: { where: { deletedAt: null }, orderBy: [{ position: "asc" }, { id: "asc" }] } },
      orderBy: [{ position: "asc" }, { id: "asc" }],
    });
    const loaded = await this.loadContractFacts(user!);
    this.inheritContractOwnerOptions(fields, loaded.fields);
    const derivedRows = derivedTable.name === STANDARD_MANAGEMENT_TABLES.contractManagement
      ? (await this.derivedStandardUnitRows(derivedTableId, fields, loaded, user!)).rows
      : await this.derivedContractRows(derivedTableId, fields, loaded);
    const derivedRow = derivedRows.find((row) => row.id === derivedRecordIdOrFieldId);
    const sourceContracts = derivedRow?.sourceContracts ?? [];
    if (sourceContracts.length === 0) {
      throw new ApiException(HttpStatus.CONFLICT, "DERIVED_RECORD_READ_ONLY", "该派生关系没有可写回的事实合同");
    }
    if (sourceContracts.length > 1) {
      throw new ApiException(HttpStatus.CONFLICT, "DERIVED_RECORD_AMBIGUOUS", "该派生关系聚合了多份合同，不能直接编辑");
    }
    const sourceContract = sourceContracts[0]!;
    return {
      sourceTableId: sourceTable.id,
      sourceFieldId: sourceField.id,
      sourceRecordId: sourceContract.recordId,
      sourceVersion: sourceContract.version,
    };
  }

  async assertMutableTable(
    tableId: string,
    client: DatabaseClient = this.prisma,
  ): Promise<void> {
    const table = await client.dataTable.findFirst({
      where: { id: tableId, deletedAt: null },
      select: { name: true },
    });
    if (table) this.assertMutableTableName(table.name);
  }

  async assertUnitIdentityUnique(
    tableName: string,
    tableId: string,
    fields: RecordField[],
    candidates: Array<{ recordId?: string; data: Record<string, JsonValue> }>,
    client: Prisma.TransactionClient,
  ): Promise<void> {
    if (tableName !== STANDARD_MANAGEMENT_TABLES.units || candidates.length === 0) return;
    const nameField = fields.find((field) => field.name === "单位名称");
    if (!nameField) return;

    await client.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`standard-management-unit-identity:${tableId}`}, 0))`;
    const excludedIds = candidates.flatMap((candidate) => candidate.recordId ? [candidate.recordId] : []);
    const rows = await client.record.findMany({
      where: { tableId, deletedAt: null, ...(excludedIds.length ? { id: { notIn: excludedIds } } : {}) },
      select: { id: true, data: true },
    });
    const seen = new Map<string, string>();
    for (const row of rows) {
      const value = jsonObject(row.data)[nameField.id];
      if (typeof value === "string" && value.trim()) seen.set(normalizeBusinessRelationText(value), row.id);
    }
    for (const candidate of candidates) {
      const value = candidate.data[nameField.id];
      if (typeof value !== "string" || !value.trim()) continue;
      const key = normalizeBusinessRelationText(value);
      const conflict = seen.get(key);
      if (conflict && conflict !== candidate.recordId) {
        throw new ApiException(
          HttpStatus.CONFLICT,
          "UNIQUE_FIELD_CONFLICT",
          "单位名称与现有单位的安全规范化名称重复",
          { fieldId: nameField.id, fieldName: nameField.name, conflictingRecordId: conflict },
        );
      }
      seen.set(key, candidate.recordId ?? `new:${seen.size}`);
    }
  }

  async assertRecordDeleteAllowed(
    recordId: string,
    tableName: string,
    client: DatabaseClient,
  ): Promise<void> {
    if (tableName !== STANDARD_MANAGEMENT_TABLES.units && tableName !== STANDARD_MANAGEMENT_TABLES.standards) return;
    const contractReferences = await client.recordRelation.count({
      where: {
        targetRecordId: recordId,
        deletedAt: null,
        sourceRecord: { deletedAt: null, table: { name: STANDARD_MANAGEMENT_TABLES.contracts, deletedAt: null } },
        sourceField: { deletedAt: null },
      },
    });
    if (tableName === STANDARD_MANAGEMENT_TABLES.units) {
      const participantReferences = await client.recordRelation.count({
        where: {
          targetRecordId: recordId,
          deletedAt: null,
          sourceRecord: { deletedAt: null, table: { name: STANDARD_MANAGEMENT_TABLES.standards, deletedAt: null } },
          sourceField: { name: "参编单位", deletedAt: null },
        },
      });
      if (contractReferences === 0 && participantReferences === 0) return;
      throw new ApiException(
        HttpStatus.CONFLICT,
        "REFERENCED_MASTER_RECORD",
        `该单位已被 ${contractReferences} 条合同或 ${participantReferences} 个当前业务关系引用，无法直接删除`,
        { recordId, tableName, contractReferences, participantReferences },
      );
    }
    const [participantReferences, historicalVersions] = await Promise.all([
      client.recordRelation.count({
        where: {
          sourceRecordId: recordId,
          deletedAt: null,
          sourceField: { name: "参编单位", deletedAt: null },
          targetRecord: { deletedAt: null, table: { name: STANDARD_MANAGEMENT_TABLES.units, deletedAt: null } },
        },
      }),
      client.participantListVersion.count({ where: { standardId: recordId } }),
    ]);
    if (contractReferences === 0 && participantReferences === 0 && historicalVersions === 0) return;
    throw new ApiException(
      HttpStatus.CONFLICT,
      "REFERENCED_MASTER_RECORD",
      `该标准已被 ${contractReferences} 条合同、${participantReferences} 个当前参编单位和 ${historicalVersions} 个历史名单版本引用，无法直接删除`,
      { recordId, tableName, contractReferences, participantReferences, historicalVersions },
    );
  }

  async deleteStandardParticipant(
    standardId: string,
    participantKey: string,
    expectedVersion: number,
    user: AuthUserDto,
    context: AdminActionContext,
  ): Promise<{ deleted: true; version: number }> {
    const standardTable = await this.prisma.dataTable.findFirst({
      where: { name: STANDARD_MANAGEMENT_TABLES.standards, deletedAt: null },
      select: { id: true },
    });
    if (!standardTable) throw new ApiException(HttpStatus.CONFLICT, "BUSINESS_CONFIGURATION_INVALID", "标准库不存在");
    if (!user.isAdmin) await this.permissions.requireEdit(user.id, standardTable.id);

    return this.prisma.$transaction(async (transaction) => {
      await transaction.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`participant-list-standard:${standardId}`}, 0))`;
      const standard = await transaction.record.findFirst({ where: { id: standardId, tableId: standardTable.id, deletedAt: null }, select: { id: true } });
      if (!standard) throw new ApiException(HttpStatus.NOT_FOUND, "STANDARD_NOT_FOUND", "标准不存在或已删除");
      const current = await transaction.participantListVersion.findFirst({ where: { standardId, isCurrent: true }, include: { members: true } });
      if (!current) throw new ApiException(HttpStatus.NOT_FOUND, "PARTICIPANT_NOT_FOUND", "当前参编单位不存在");
      if (current.version !== expectedVersion) {
        throw new ApiException(HttpStatus.CONFLICT, "PARTICIPANT_LIST_VERSION_CONFLICT", "参编名单已被其他用户更新，请刷新后重试。", { expectedVersion, currentVersion: current.version });
      }
      const normalizedKey = normalizeBusinessRelationText(participantKey);
      const removed = current.members.find((member) => participantMemberKey(member) === normalizedKey);
      if (!removed) throw new ApiException(HttpStatus.NOT_FOUND, "PARTICIPANT_NOT_FOUND", "当前参编单位不存在");

      const remaining = current.members.filter((member) => member.id !== removed.id);
      const hasCompleteOrder = current.members.every((member) => member.originalOrder !== null && member.originalOrder !== undefined);
      const nextVersion = current.version + 1;
      const version = await transaction.participantListVersion.create({
        data: { standardId, version: nextVersion, isCurrent: false, sourceType: "manual", rawText: current.rawText, importedById: context.actorUserId },
      });
      await transaction.participantListMember.createMany({
        data: remaining.map((member, index) => ({
          versionId: version.id,
          participantName: member.participantName,
          participantKey: participantMemberKey(member),
          originalOrder: hasCompleteOrder ? index + 1 : null,
        })),
      });
      await transaction.participantListVersion.updateMany({ where: { standardId, isCurrent: true }, data: { isCurrent: false } });
      await transaction.participantListVersion.update({ where: { id: version.id }, data: { isCurrent: true } });
      await transaction.auditLog.create({
        data: {
          action: "DELETE",
          userId: context.actorUserId,
          tableId: standardTable.id,
          recordId: standardId,
          beforeData: { participantKey: normalizedKey, participantName: removed.participantName, version: current.version },
          afterData: { participantKey: normalizedKey, deleted: true, version: nextVersion },
          ipAddress: context.ipAddress,
          metadata: { entityType: "participant_list_member", eventType: "STANDARD_PARTICIPANT_REMOVED", standardId, participantKey: normalizedKey, participantName: removed.participantName, version: nextVersion },
        },
      });
      return { deleted: true, version: nextVersion };
    }, { isolationLevel: "Serializable", maxWait: 10_000, timeout: 60_000 });
  }

  async deleteStandard(
    standardId: string,
    expectedVersion: number,
    user: AuthUserDto,
    context: AdminActionContext,
  ): Promise<{ success: true; contractCount: number; importCount: number; versionCount: number }> {
    const standardTable = await this.prisma.dataTable.findFirst({
      where: { name: STANDARD_MANAGEMENT_TABLES.standards, deletedAt: null },
      select: { id: true },
    });
    if (!standardTable) throw new ApiException(HttpStatus.CONFLICT, "BUSINESS_CONFIGURATION_INVALID", "标准库不存在");
    if (!user.isAdmin) await this.permissions.requireManage(user.id, standardTable.id);

    const staged: Array<{ attachmentId: string; originalPath: string; stagedPath: string }> = [];
    try {
      const result = await this.prisma.$transaction(async (transaction) => {
        await transaction.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`standard-cascade:${standardId}`}, 0))`;
        const standard = await transaction.record.findFirst({ where: { id: standardId, tableId: standardTable.id, deletedAt: null }, select: { id: true, data: true } });
        if (!standard) throw new ApiException(HttpStatus.NOT_FOUND, "STANDARD_NOT_FOUND", "标准不存在或已删除");
        const standardVersion = await transaction.record.findUnique({ where: { id: standardId }, select: { version: true } });
        if (!standardVersion || Number(standardVersion.version) !== expectedVersion) {
          throw new ApiException(HttpStatus.CONFLICT, "RECORD_VERSION_CONFLICT", "标准已被其他用户修改，请刷新后重试", { recordId: standardId, expectedVersion, actualVersion: Number(standardVersion?.version ?? 0) });
        }
        const [contractsTable, importsTable] = await Promise.all([
          transaction.dataTable.findFirst({ where: { name: STANDARD_MANAGEMENT_TABLES.contracts, deletedAt: null }, select: { id: true } }),
          transaction.dataTable.findFirst({ where: { name: STANDARD_MANAGEMENT_TABLES.participantImports, deletedAt: null }, select: { id: true } }),
        ]);
        if (!contractsTable || !importsTable) throw new ApiException(HttpStatus.CONFLICT, "BUSINESS_CONFIGURATION_INVALID", "合同或参编名单导入表配置不完整");
        const [contractStandardField, importStandardField] = await Promise.all([
          transaction.dataField.findFirst({ where: { tableId: contractsTable.id, name: "标准名称", deletedAt: null }, select: { id: true } }),
          transaction.dataField.findFirst({ where: { tableId: importsTable.id, name: "标准名称", deletedAt: null }, select: { id: true } }),
        ]);
        if (!contractStandardField || !importStandardField) throw new ApiException(HttpStatus.CONFLICT, "BUSINESS_CONFIGURATION_INVALID", "合同或参编名单标准关联字段配置不完整");
        const [contractEdges, importEdges] = await Promise.all([
          transaction.recordRelation.findMany({ where: { targetRecordId: standardId, sourceFieldId: contractStandardField.id, deletedAt: null, sourceRecord: { tableId: contractsTable.id, deletedAt: null } }, select: { sourceRecordId: true } }),
          transaction.recordRelation.findMany({ where: { targetRecordId: standardId, sourceFieldId: importStandardField.id, deletedAt: null, sourceRecord: { tableId: importsTable.id, deletedAt: null } }, select: { sourceRecordId: true } }),
        ]);
        const contractIds = [...new Set(contractEdges.map((edge) => edge.sourceRecordId))];
        const importIds = [...new Set(importEdges.map((edge) => edge.sourceRecordId))];
        const allRelatedIds = [...new Set([...contractIds, ...importIds])];

        if (contractIds.length > 0 && this.attachmentStorage) {
          const links = await transaction.recordAttachment.findMany({ where: { recordId: { in: contractIds } }, include: { attachment: { select: { id: true, storagePath: true } } } });
          for (const link of links) {
            const otherLinks = await transaction.recordAttachment.count({ where: { attachmentId: link.attachmentId, recordId: { notIn: contractIds } } });
            if (otherLinks > 0 || staged.some((item) => item.attachmentId === link.attachmentId)) continue;
            try {
              staged.push(await this.attachmentStorage.stagePurge(link.attachmentId, link.attachment.storagePath));
            } catch (error: unknown) {
              if (!(error instanceof ApiException) || (error.getResponse() as { code?: string }).code !== "ATTACHMENT_FILE_MISSING") throw error;
            }
          }
        }

        const relationWhere: Prisma.RecordRelationWhereInput[] = [{ sourceRecordId: standardId }, { targetRecordId: standardId }];
        if (allRelatedIds.length > 0) relationWhere.push({ sourceRecordId: { in: allRelatedIds } });
        await transaction.recordRelation.deleteMany({ where: { OR: relationWhere } });
        if (contractIds.length > 0) await transaction.recordAttachment.deleteMany({ where: { recordId: { in: contractIds } } });
        if (staged.length > 0) await transaction.attachment.deleteMany({ where: { id: { in: staged.map((item) => item.attachmentId) } } });
        if (allRelatedIds.length > 0) await transaction.record.deleteMany({ where: { id: { in: allRelatedIds } } });
        const versionCount = await transaction.participantListVersion.count({ where: { standardId } });
        await transaction.participantListVersion.deleteMany({ where: { standardId } });
        await transaction.record.delete({ where: { id: standardId } });
        await transaction.auditLog.create({ data: { action: "DELETE", userId: context.actorUserId, tableId: standardTable.id, recordId: standardId, beforeData: standard.data as Prisma.InputJsonValue, afterData: { id: standardId, deleted: true, contractCount: contractIds.length, importCount: importIds.length, versionCount }, ipAddress: context.ipAddress, metadata: { entityType: "standard", eventType: "STANDARD_CASCADE_DELETED", standardId, contractCount: contractIds.length, importCount: importIds.length, versionCount } } });
        return { contractCount: contractIds.length, importCount: importIds.length, versionCount };
      }, { isolationLevel: "Serializable", maxWait: 10_000, timeout: 120_000 });
      if (this.attachmentStorage) await Promise.all(staged.map((item) => this.attachmentStorage!.commitStagedPurge(item.stagedPath)));
      return { success: true, ...result };
    } catch (error) {
      if (this.attachmentStorage) await Promise.all(staged.map((item) => this.attachmentStorage!.restoreStagedPurge(item.originalPath, item.stagedPath)));
      throw error;
    }
  }

  applyContractCalculations(
    tableName: string,
    fields: RecordField[],
    data: Record<string, JsonValue>,
  ): Record<string, JsonValue> {
    return applyContractCalculations(tableName, fields, data);
  }

  async queryDerived(
    tableId: string,
    query: DerivedQuery,
    user: AuthUserDto,
  ): Promise<RecordListResponse | null> {
    const table = await this.prisma.dataTable.findFirst({
      where: { id: tableId, deletedAt: null },
      select: { id: true, name: true },
    });
    if (!table || (!this.isDerivedTableName(table.name) && table.name !== STANDARD_MANAGEMENT_TABLES.standards)) return null;
    if (!user.isAdmin) await this.permissions.requireView(user.id, table.id);

    const fields = await this.prisma.dataField.findMany({
      where: { tableId, deletedAt: null },
      include: { options: { where: { deletedAt: null }, orderBy: [{ position: "asc" }, { id: "asc" }] } },
      orderBy: [{ position: "asc" }, { id: "asc" }],
    });
    let rows: DerivedRow[];
    let searchAliases = new Map<string, string[]>();
    if (table.name === STANDARD_MANAGEMENT_TABLES.standards) {
      rows = await this.standardRows(table.id, fields, user);
    } else {
      const loaded = await this.loadContractFacts(user);
      this.inheritContractOwnerOptions(fields, loaded.fields);
      if (table.name === STANDARD_MANAGEMENT_TABLES.contractManagement) {
        const derived = await this.derivedStandardUnitRows(table.id, fields, loaded, user);
        rows = derived.rows;
        searchAliases = derived.searchAliases;
      } else {
        rows = await this.derivedContractRows(table.id, fields, loaded);
        searchAliases = new Map(loaded.facts.map((fact) => [fact.record.id, fact.searchAliases]));
      }
    }

    rows = this.applySearch(rows, fields, query.search, searchAliases);
    rows = this.applyFilters(rows, fields, query.filters ?? [], query.filterConjunction ?? "all");
    rows = this.applySort(rows, fields, query.groups ?? [], query.sorts ?? [], table.name, query.aggregateSort);
    const total = rows.length;
    return {
      items: rows.slice(query.offset, query.offset + query.limit),
      total,
      limit: query.limit,
      offset: query.offset,
    } as unknown as RecordListResponse;
  }

  async queryStandardRecord(
    tableId: string,
    recordId: string,
    user: AuthUserDto,
  ): Promise<DerivedRow | null> {
    const table = await this.prisma.dataTable.findFirst({
      where: { id: tableId, name: STANDARD_MANAGEMENT_TABLES.standards, deletedAt: null },
      select: { id: true },
    });
    if (!table) return null;
    if (!user.isAdmin) await this.permissions.requireView(user.id, table.id);
    const fields = await this.prisma.dataField.findMany({
      where: { tableId, deletedAt: null },
      include: { options: { where: { deletedAt: null }, orderBy: [{ position: "asc" }, { id: "asc" }] } },
      orderBy: [{ position: "asc" }, { id: "asc" }],
    });
    return (await this.standardRows(tableId, fields, user)).find((row) => row.id === recordId) ?? null;
  }

  async standardBusinessDetail(standardId: string, user: AuthUserDto): Promise<StandardBusinessDetail> {
    const [standards, units, contracts] = await Promise.all([
      this.prisma.dataTable.findFirst({ where: { name: STANDARD_MANAGEMENT_TABLES.standards, deletedAt: null } }),
      this.prisma.dataTable.findFirst({ where: { name: STANDARD_MANAGEMENT_TABLES.units, deletedAt: null } }),
      this.prisma.dataTable.findFirst({ where: { name: STANDARD_MANAGEMENT_TABLES.contracts, deletedAt: null } }),
    ]);
    if (!standards || !units || !contracts) throw new ApiException(HttpStatus.CONFLICT, "BUSINESS_CONFIGURATION_INVALID", "标准、单位或合同事实表配置不完整");
    if (!user.isAdmin) await this.permissions.requireView(user.id, standards.id);
    const [standardFields, unitFields, contractFields, standard] = await Promise.all([
      this.prisma.dataField.findMany({ where: { tableId: standards.id, deletedAt: null }, include: { options: { where: { deletedAt: null } } } }),
      this.prisma.dataField.findMany({ where: { tableId: units.id, deletedAt: null }, include: { options: { where: { deletedAt: null } } } }),
      this.prisma.dataField.findMany({ where: { tableId: contracts.id, deletedAt: null } }),
      this.prisma.record.findFirst({ where: { id: standardId, tableId: standards.id, deletedAt: null } }),
    ]);
    if (!standard) throw new ApiException(HttpStatus.NOT_FOUND, "STANDARD_NOT_FOUND", "标准不存在或已删除");
    const standardByName = new Map(standardFields.map((field) => [field.name, field]));
    const unitByName = new Map(unitFields.map((field) => [field.name, field]));
    const contractByName = new Map(contractFields.map((field) => [field.name, field]));
    const contractStandard = contractByName.get("标准名称");
    const contractUnit = contractByName.get("客户单位");
    if (!contractStandard || !contractUnit) throw new ApiException(HttpStatus.CONFLICT, "BUSINESS_CONFIGURATION_INVALID", "合同 Relation 配置不完整");
    const [standardContractEdges, currentVersion] = await Promise.all([
      this.prisma.recordRelation.findMany({ where: { targetRecordId: standardId, sourceFieldId: contractStandard.id, deletedAt: null, sourceRecord: { deletedAt: null } }, select: { sourceRecordId: true } }),
      this.prisma.participantListVersion.findFirst({
        where: { standardId, isCurrent: true },
        include: { members: true, importedBy: { select: { displayName: true } } },
      }),
    ]);
    const contractIds = standardContractEdges.map((edge) => edge.sourceRecordId);
    const [contractRows, contractUnitEdges] = await Promise.all([
      this.prisma.record.findMany({ where: { id: { in: contractIds }, deletedAt: null } }),
      this.prisma.recordRelation.findMany({ where: { sourceRecordId: { in: contractIds }, sourceFieldId: contractUnit.id, deletedAt: null }, select: { sourceRecordId: true, targetRecordId: true } }),
    ]);
    const contractUnitIds = new Set(contractUnitEdges.map((edge) => edge.targetRecordId));
    const unitRows = await this.prisma.record.findMany({ where: { id: { in: [...contractUnitIds] }, tableId: units.id, deletedAt: null } });
    const unitRowsById = new Map(unitRows.map((row) => [row.id, row]));
    const unitValue = (unitId: string, name: string): string | null => {
      const row = unitRowsById.get(unitId);
      const field = unitByName.get(name);
      const value = row && field ? jsonObject(row.data)[field.id] : null;
      if (field?.fieldType === "single_select" && typeof value === "string") return field.options.find((option) => option.id === value)?.label ?? null;
      return typeof value === "string" && value.trim() ? value : null;
    };
    const unitInfo = (unitId: string) => ({
      name: unitValue(unitId, "单位名称") ?? "未命名单位",
      abbreviation: unitValue(unitId, "单位简称"),
      type: unitValue(unitId, "单位类型"),
    });
    const contractUnitIdsByParticipantKey = new Map<string, Set<string>>();
    for (const unitId of contractUnitIds) {
      const name = unitInfo(unitId).name;
      const key = normalizeBusinessRelationText(name);
      const ids = contractUnitIdsByParticipantKey.get(key) ?? new Set<string>();
      ids.add(unitId);
      contractUnitIdsByParticipantKey.set(key, ids);
    }
    const participantKeys = new Set(currentVersion?.members.map(participantMemberKey) ?? []);
    const participants = (currentVersion?.members ?? []).map((member) => ({
      participantKey: participantMemberKey(member),
      name: member.participantName,
      originalOrder: member.originalOrder,
      status: contractUnitIdsByParticipantKey.has(participantMemberKey(member)) ? "已参编已签合同" as const : "已参编未签合同" as const,
    })).sort((left, right) => (left.originalOrder ?? Number.MAX_SAFE_INTEGER) - (right.originalOrder ?? Number.MAX_SAFE_INTEGER) || left.name.localeCompare(right.name, "zh-CN"));
    const exceptions = [...contractUnitIds].filter((unitId) => !participantKeys.has(normalizeBusinessRelationText(unitInfo(unitId).name))).map((unitId) => ({
      unitId,
      ...unitInfo(unitId),
      contracts: contractUnitEdges.filter((edge) => edge.targetRecordId === unitId).flatMap((edge) => {
        const row = contractRows.find((candidate) => candidate.id === edge.sourceRecordId);
        if (!row) return [];
        const data = jsonObject(row.data);
        const amount = numeric(data[contractByName.get("合同金额")?.id ?? ""]);
        const received = numeric(data[contractByName.get("累计到账金额")?.id ?? ""]);
        const signedDate = data[contractByName.get("签约日期")?.id ?? ""];
        return [{ id: row.id, signedDate: typeof signedDate === "string" ? signedDate : null, amount, received, remaining: Math.max(0, amount - received) }];
      }),
    }));
    const standardData = jsonObject(standard.data);
    const standardValue = (name: string): string | null => {
      const field = standardByName.get(name);
      const value = field ? standardData[field.id] : null;
      if (field?.fieldType === "single_select" && typeof value === "string") return field.options.find((option) => option.id === value)?.label ?? null;
      return typeof value === "string" && value.trim() ? value : null;
    };
    const exceptionContracts = exceptions.flatMap((exception) => exception.contracts);
    return {
      standard: { id: standard.id, name: standardValue("标准名称") ?? "未命名标准", code: standardValue("标准编号"), type: standardValue("标准类型"), status: standardValue("标准状态"), notes: standardValue("备注") },
      list: {
        status: currentVersion ? "IMPORTED" : "NOT_IMPORTED",
        currentVersion: currentVersion?.version ?? 0,
        importedAt: currentVersion?.importedAt ?? null,
        importedBy: currentVersion?.importedBy?.displayName ?? null,
      },
      stats: {
        participantCount: participants.length,
        exceptionCount: exceptions.length,
        contractCount: contractRows.length,
        contractAmount: contractRows.reduce((sum, row) => sum + numeric(jsonObject(row.data)[contractByName.get("合同金额")?.id ?? ""]), 0),
        receivedAmount: contractRows.reduce((sum, row) => sum + numeric(jsonObject(row.data)[contractByName.get("累计到账金额")?.id ?? ""]), 0),
        remainingAmount: exceptionContracts.reduce((sum, contract) => sum + contract.remaining, 0),
      },
      participants,
      exceptions,
      canEdit: user.isAdmin || await this.permissions.canEditTable(user.id, standards.id),
    };
  }

  private async standardRows(tableId: string, fields: RecordField[], user: AuthUserDto): Promise<DerivedRow[]> {
    const records = await this.prisma.record.findMany({ where: { tableId, deletedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    const byName = new Map(fields.map((field) => [field.name, field]));
    const unitsTable = await this.prisma.dataTable.findFirst({ where: { name: STANDARD_MANAGEMENT_TABLES.units, deletedAt: null }, select: { id: true, primaryFieldId: true } });
    const contractsTable = await this.prisma.dataTable.findFirst({ where: { name: STANDARD_MANAGEMENT_TABLES.contracts, deletedAt: null }, select: { id: true } });
    const contractFields = contractsTable ? await this.prisma.dataField.findMany({ where: { tableId: contractsTable.id, deletedAt: null }, select: { id: true, name: true } }) : [];
    const contractRows = contractsTable ? await this.prisma.record.findMany({ where: { tableId: contractsTable.id, deletedAt: null }, select: { id: true, data: true } }) : [];
    const standardField = contractFields.find((field) => field.name === "标准名称");
    const unitField = contractFields.find((field) => field.name === "客户单位");
    const contractEdges = standardField && unitField ? await this.prisma.recordRelation.findMany({
      where: { sourceRecordId: { in: contractRows.map((record) => record.id) }, sourceFieldId: { in: [standardField.id, unitField.id] }, deletedAt: null },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }) : [];
    const unitRows = unitsTable ? await this.prisma.record.findMany({ where: { tableId: unitsTable.id, deletedAt: null }, select: { id: true, data: true } }) : [];
    const unitById = new Map(unitRows.map((record) => [record.id, record]));
    const [currentVersions, canSeeContracts] = await Promise.all([
      this.prisma.participantListVersion.findMany({
        where: { standardId: { in: records.map((record) => record.id) }, isCurrent: true },
        include: { members: { orderBy: [{ originalOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }] } },
      }),
      Boolean(contractsTable) && (user.isAdmin || await this.permissions.canViewTable(user.id, contractsTable!.id)),
    ]);
    const membersByStandard = new Map(currentVersions.map((version) => [version.standardId, version.members]));
    const unitLabel = (unitId: string): string => {
      const raw = unitsTable?.primaryFieldId ? jsonObject(unitById.get(unitId)?.data ?? {})[unitsTable.primaryFieldId] : undefined;
      return typeof raw === "string" ? raw : `记录 ${unitId.slice(0, 8)}`;
    };
    return records.map((record) => {
      const data = { ...jsonObject(record.data) };
      const relationDisplay: Record<string, RelationDisplayState> = {};
      const participants = membersByStandard.get(record.id) ?? [];
      const participantField = byName.get("参编单位");
      if (participantField) data[participantField.id] = participants.map((member) => member.participantName).join("、");
      const contracts = (canSeeContracts ? contractRows : []).flatMap((contract) => {
        const standardId = contractEdges.find((edge) => edge.sourceRecordId === contract.id && edge.sourceFieldId === standardField?.id)?.targetRecordId;
        const unitId = contractEdges.find((edge) => edge.sourceRecordId === contract.id && edge.sourceFieldId === unitField?.id)?.targetRecordId;
        return standardId === record.id && unitId ? [{ contract, unitId, participantKey: normalizeBusinessRelationText(unitLabel(unitId)) }] : [];
      });
      const summary = summarizeParticipantStatuses(
        participants.map((member) => member.participantName),
        contracts.map((entry) => unitLabel(entry.unitId)),
      );
      const set = (name: string, value: JsonValue): void => { const field = byName.get(name); if (field) data[field.id] = value; };
      set("参编单位数", summary.participantCount);
      set("已签合同参编数", summary.signedParticipantCount);
      set("已参编未签合同数", summary.unsignedParticipantCount);
      set("名单外合同单位数", summary.contractOnlyCount);
      return {
        id: record.id,
        tableId,
        data,
        version: Number(record.version),
        createdBy: record.createdById,
        updatedBy: record.updatedById,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        relationDisplay,
      };
    });
  }

  private async loadContractFacts(user: AuthUserDto): Promise<LoadedFacts> {
    const table = await this.prisma.dataTable.findFirst({
      where: { name: STANDARD_MANAGEMENT_TABLES.contracts, deletedAt: null },
      select: { id: true },
    });
    if (!table) throw new ApiException(HttpStatus.CONFLICT, "BUSINESS_CONFIGURATION_INVALID", "客户合同信息总表不存在");
    const fields = await this.prisma.dataField.findMany({
      where: { tableId: table.id, deletedAt: null },
      include: { options: { where: { deletedAt: null }, orderBy: [{ position: "asc" }, { id: "asc" }] } },
      orderBy: [{ position: "asc" }, { id: "asc" }],
    });
    const relationFields = fields.filter((field) => field.fieldType === "relation");
    const records = await this.prisma.record.findMany({
      where: { tableId: table.id, deletedAt: null },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    const edges = relationFields.length === 0 ? [] : await this.prisma.recordRelation.findMany({
      where: {
        sourceRecordId: { in: records.map((record) => record.id) },
        sourceFieldId: { in: relationFields.map((field) => field.id) },
        deletedAt: null,
      },
      include: {
        targetRecord: {
          include: {
            table: {
              include: {
                primaryField: true,
                fields: {
                  where: { name: "单位简称", deletedAt: null },
                  select: { id: true, name: true },
                },
              },
            },
          },
        },
      },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    });
    const canSeeTarget = new Map<string, boolean>();
    for (const field of relationFields) {
      const targetTableId = String(object(field.config).targetTableId ?? "");
      if (!canSeeTarget.has(targetTableId)) {
        canSeeTarget.set(targetTableId, user.isAdmin || await this.permissions.canViewTable(user.id, targetTableId));
      }
    }
    const facts = records.map((record) => {
      const data = { ...jsonObject(record.data) };
      const relationDisplay: Record<string, RelationDisplayState> = {};
      for (const field of relationFields) {
        const targetTableId = String(object(field.config).targetTableId ?? "");
        const accessible = canSeeTarget.get(targetTableId) === true;
        const fieldEdges = edges.filter((edge) => edge.sourceRecordId === record.id && edge.sourceFieldId === field.id);
        const values = accessible ? fieldEdges.map((edge) => {
          const primaryId = edge.targetRecord.table.primaryFieldId;
          const targetData = jsonObject(edge.targetRecord.data);
          const rawLabel = primaryId ? targetData[primaryId] : undefined;
          return {
            recordId: edge.targetRecord.id,
            label: typeof rawLabel === "string" ? rawLabel : `记录 ${edge.targetRecord.id.slice(0, 8)}`,
            isDeleted: edge.targetRecord.deletedAt !== null,
          };
        }) : [];
        relationDisplay[field.id] = { accessible, values };
        if (fieldEdges.length > 0) {
          const multiple = object(field.config).multiple === true;
          data[field.id] = multiple ? fieldEdges.map((edge) => edge.targetRecordId) : fieldEdges[0]!.targetRecordId;
        }
      }
      const searchAliases = relationFields.flatMap((field) => {
        const targetTableId = String(object(field.config).targetTableId ?? "");
        if (field.name !== "客户单位" || canSeeTarget.get(targetTableId) !== true) return [];
        return edges
          .filter((edge) => edge.sourceRecordId === record.id && edge.sourceFieldId === field.id)
          .flatMap((edge) => {
            const shortNameField = edge.targetRecord.table.fields.find((candidate) => candidate.name === "单位简称");
            const value = shortNameField ? jsonObject(edge.targetRecord.data)[shortNameField.id] : undefined;
            return typeof value === "string" && value.trim() ? [value] : [];
          });
      });
      return { record, data, relationDisplay, searchAliases };
    });
    const canViewAttachments = user.isAdmin || await this.permissions.canViewTable(user.id, table.id);
    return {
      facts,
      fields: fields.map(({ id, name, fieldType, config, options }) => ({ id, name, fieldType, config, options })),
      canViewAttachments,
    };
  }

  private async derivedContractRows(
    tableId: string,
    fields: RecordField[],
    loaded: LoadedFacts,
  ): Promise<DerivedRow[]> {
    const sourceByName = new Map(loaded.fields.map((field) => [field.name, field]));
    const targetByName = new Map(fields.map((field) => [field.name, field]));
    const sourceUnit = sourceByName.get("客户单位");
    const sourceStandard = sourceByName.get("标准名称");
    if (!sourceUnit || !sourceStandard) return [];

    const unitIds = [...new Set(loaded.facts.flatMap((fact) => typeof fact.data[sourceUnit.id] === "string" ? [fact.data[sourceUnit.id] as string] : []))];
    const [currentVersions, unitsTable] = await Promise.all([
      this.prisma.participantListVersion.findMany({ where: { isCurrent: true }, select: { standardId: true, members: { select: { participantName: true } } } }),
      this.prisma.dataTable.findFirst({ where: { name: STANDARD_MANAGEMENT_TABLES.units, deletedAt: null }, select: { id: true, primaryFieldId: true } }),
    ]);
    const unitRows = unitsTable && unitIds.length > 0
      ? await this.prisma.record.findMany({ where: { id: { in: unitIds }, tableId: unitsTable.id, deletedAt: null }, select: { id: true, data: true } })
      : [];
    const unitNameById = new Map(unitRows.flatMap((unit) => {
      const name = unitsTable?.primaryFieldId ? jsonObject(unit.data)[unitsTable.primaryFieldId] : null;
      return typeof name === "string" && name.trim() ? [[unit.id, name] as const] : [];
    }));
    const participantPairs = new Set((currentVersions ?? []).flatMap((version) => version.members.map((member) => participantPairKey(version.standardId, member.participantName))));
    const sourceAttachment = sourceByName.get("附件");
    const attachmentValues = sourceAttachment && this.attachments && loaded.canViewAttachments
      ? await this.attachments.materialize(loaded.facts.map((fact) => fact.record.id), [sourceAttachment])
      : new Map();
    const statusTarget = targetByName.get("参编状态");
    const statusOption = (label: string) => statusTarget?.options.find((option) => option.deletedAt === null && option.label === label)?.id;
    const mappings = [
      ["客户单位", "客户单位"],
      ["标准名称", "标准名称"],
      ["负责人", "负责人"],
      ["合同金额", "合同金额"],
      ["累计到账金额", "已支付金额"],
      ["剩余应收", "未支付金额"],
      ["签约日期", "签订时间"],
      ["备注", "备注"],
    ] as const;
    return loaded.facts.map((fact) => {
      const data: Record<string, JsonValue> = {};
      const relationDisplay: Record<string, RelationDisplayState> = {};
      for (const [sourceName, targetName] of mappings) {
        const source = sourceByName.get(sourceName);
        const target = targetByName.get(targetName);
        if (!source || !target) continue;
        const value = fact.data[source.id];
        if (value !== undefined) data[target.id] = value;
        if (source.fieldType === "relation" && fact.relationDisplay[source.id]) {
          relationDisplay[target.id] = fact.relationDisplay[source.id]!;
        }
      }
      const standardId = typeof fact.data[sourceStandard.id] === "string" ? fact.data[sourceStandard.id] as string : null;
      const unitId = typeof fact.data[sourceUnit.id] === "string" ? fact.data[sourceUnit.id] as string : null;
      const status = statusOption(contractParticipantStatus(participantPairs, standardId, unitId ? unitNameById.get(unitId) ?? null : null));
      if (statusTarget && status) data[statusTarget.id] = status;
      const targetAttachment = targetByName.get("附件");
      if (targetAttachment && sourceAttachment) {
        data[targetAttachment.id] = (attachmentValues.get(fact.record.id)?.data[sourceAttachment.id] ?? []) as unknown as JsonValue;
      }
      return this.factRow(tableId, fact, data, relationDisplay);
    });
  }

  private async derivedStandardUnitRows(
    tableId: string,
    fields: RecordField[],
    loaded: LoadedFacts,
    user: AuthUserDto,
  ): Promise<{ rows: DerivedRow[]; searchAliases: Map<string, string[]> }> {
    const sourceByName = new Map(loaded.fields.map((field) => [field.name, field]));
    const targetByName = new Map(fields.map((field) => [field.name, field]));
    const sourceUnit = sourceByName.get("客户单位");
    const sourceStandard = sourceByName.get("标准名称");
    if (!sourceUnit || !sourceStandard) return { rows: [], searchAliases: new Map() };

    const [standardsTable, unitsTable] = await Promise.all([
      this.prisma.dataTable.findFirst({ where: { name: STANDARD_MANAGEMENT_TABLES.standards, deletedAt: null }, select: { id: true, primaryFieldId: true } }),
      this.prisma.dataTable.findFirst({ where: { name: STANDARD_MANAGEMENT_TABLES.units, deletedAt: null }, select: { id: true, primaryFieldId: true } }),
    ]);
    if (!standardsTable || !unitsTable) return { rows: [], searchAliases: new Map() };

    const contractUnitIds = [...new Set(loaded.facts.flatMap((fact) => typeof fact.data[sourceUnit.id] === "string" ? [fact.data[sourceUnit.id] as string] : []))];
    const [currentVersions, unitRows, unitShortField, canSeeStandards] = await Promise.all([
      this.prisma.participantListVersion.findMany({
        where: { isCurrent: true, standard: { deletedAt: null } },
        include: { members: true },
      }),
      this.prisma.record.findMany({ where: { id: { in: contractUnitIds }, tableId: unitsTable.id, deletedAt: null }, select: { id: true, data: true, createdAt: true, updatedAt: true } }),
      this.prisma.dataField.findFirst({ where: { tableId: unitsTable.id, name: "单位简称", deletedAt: null }, select: { id: true } }),
      user.isAdmin ? Promise.resolve(true) : this.permissions.canViewTable(user.id, standardsTable.id),
    ]);
    const unitById = new Map(unitRows.map((record) => [record.id, record]));
    const label = (record: { id: string; data: Prisma.JsonValue } | undefined, primaryFieldId: string | null): string => {
      const raw = primaryFieldId && record ? jsonObject(record.data)[primaryFieldId] : undefined;
      return typeof raw === "string" && raw.trim() ? raw : `记录 ${record?.id.slice(0, 8) ?? "未知"}`;
    };
    const currentMemberByPair = new Map<string, { name: string; order: number | null }>();
    const importedAtByStandard = new Map<string, Date>();
    for (const version of currentVersions) {
      importedAtByStandard.set(version.standardId, version.importedAt);
      for (const member of version.members) {
        currentMemberByPair.set(participantPairKey(version.standardId, member.participantName), { name: member.participantName, order: member.originalOrder });
      }
    }

    // Current participant-list members own the participant rows. Contract-only
    // units remain as separate exception rows so the business anomaly stays
    // visible, but they are never included in participant statistics.
    const grouped = new Map<string, { standardId: string; participantKey: string; participantName: string; unitId: string | null; contracts: FactRow[] }>();
    for (const fact of loaded.facts) {
      const standardId = typeof fact.data[sourceStandard.id] === "string" ? fact.data[sourceStandard.id] as string : null;
      const unitId = typeof fact.data[sourceUnit.id] === "string" ? fact.data[sourceUnit.id] as string : null;
      if (!standardId || !unitId) continue;
      const participantName = label(unitById.get(unitId), unitsTable.primaryFieldId);
      const participantKey = normalizeBusinessRelationText(participantName);
      const key = `${standardId}:${participantKey}`;
      const entry = grouped.get(key) ?? { standardId, participantKey, participantName, unitId, contracts: [] };
      if (!entry.unitId) entry.unitId = unitId;
      entry.contracts.push(fact);
      grouped.set(key, entry);
    }
    for (const [key, member] of currentMemberByPair) {
      const existing = grouped.get(key);
      if (existing) {
        // The participant list owns the row identity and display name. Contract
        // units only contribute contract facts and status evidence.
        existing.participantName = member.name;
        continue;
      }
      const separator = key.indexOf(":");
      const standardId = key.slice(0, separator);
      const participantKey = key.slice(separator + 1);
      grouped.set(key, { standardId, participantKey, participantName: member.name, unitId: null, contracts: [] });
    }

    const standardIds = [...new Set([...grouped.values()].map((entry) => entry.standardId))];
    const standardRows = await this.prisma.record.findMany({ where: { id: { in: standardIds }, tableId: standardsTable.id, deletedAt: null }, select: { id: true, data: true, createdAt: true, updatedAt: true } });
    const standardById = new Map(standardRows.map((record) => [record.id, record]));
    const sourceAttachment = sourceByName.get("附件");
    const attachmentValues = sourceAttachment && this.attachments && loaded.canViewAttachments
      ? await this.attachments.materialize(loaded.facts.map((fact) => fact.record.id), [sourceAttachment])
      : new Map();
    const statusTarget = targetByName.get("参编状态");
    const statusOption = (statusLabel: string) => statusTarget?.options.find((option) => option.deletedAt === null && option.label === statusLabel)?.id;
    const sourceAmount = sourceByName.get("合同金额");
    const sourceReceived = sourceByName.get("累计到账金额");
    const sourceRemaining = sourceByName.get("剩余应收");
    const sourceDate = sourceByName.get("签约日期");
    const sourceNotes = sourceByName.get("备注");
    const sourceOwner = sourceByName.get("负责人");
    const targetStandard = targetByName.get("标准名称");
    const targetUnit = targetByName.get("客户单位");
    const targetOwner = targetByName.get("负责人");
    const targetOrder = targetByName.get("原始参编顺序");
    const targetCount = targetByName.get("合同数量");
    const targetAmount = targetByName.get("合同金额");
    const targetReceived = targetByName.get("已支付金额");
    const targetRemaining = targetByName.get("未支付金额");
    const targetDate = targetByName.get("签订时间");
    const targetNotes = targetByName.get("备注");
    const targetAttachment = targetByName.get("附件");
    const searchAliases = new Map<string, string[]>();

    const rows = [...grouped.entries()].map(([key, entry]) => {
      const standard = standardById.get(entry.standardId);
      const standardLabel = label(standard, standardsTable.primaryFieldId);
      const data: Record<string, JsonValue> = {};
      const relationDisplay: Record<string, RelationDisplayState> = {};
      if (targetStandard) {
        data[targetStandard.id] = entry.standardId;
        relationDisplay[targetStandard.id] = { accessible: canSeeStandards, values: canSeeStandards ? [{ recordId: entry.standardId, label: standardLabel, isDeleted: false }] : [] };
      }
      if (targetUnit) {
        data[targetUnit.id] = entry.unitId ?? `participant:${entry.standardId}:${entry.participantKey}`;
        relationDisplay[targetUnit.id] = { accessible: true, values: [{ recordId: entry.unitId ?? `participant:${entry.standardId}:${entry.participantKey}`, label: entry.participantName, isDeleted: false }] };
      }
      if (targetOwner && sourceOwner) {
        const ownerIds = [...new Set(entry.contracts
          .map((fact) => fact.data[sourceOwner.id])
          .filter((value): value is string => typeof value === "string" && value.length > 0))];
        if (ownerIds.length === 1) data[targetOwner.id] = ownerIds[0]!;
      }
      const currentMember = currentMemberByPair.get(key);
      const isParticipant = Boolean(currentMember);
      const originalOrder = currentMember?.order ?? null;
      if (targetOrder && originalOrder !== null) data[targetOrder.id] = originalOrder;
      if (targetCount) data[targetCount.id] = entry.contracts.length;
      if (targetAmount) data[targetAmount.id] = entry.contracts.reduce((sum, fact) => sum + numeric(sourceAmount ? fact.data[sourceAmount.id] : undefined), 0);
      if (targetReceived) data[targetReceived.id] = entry.contracts.reduce((sum, fact) => sum + numeric(sourceReceived ? fact.data[sourceReceived.id] : undefined), 0);
      if (targetRemaining) data[targetRemaining.id] = entry.contracts.reduce((sum, fact) => sum + numeric(sourceRemaining ? fact.data[sourceRemaining.id] : undefined), 0);
      if (targetDate && sourceDate) {
        const dates = entry.contracts.flatMap((fact) => typeof fact.data[sourceDate.id] === "string" ? [fact.data[sourceDate.id] as string] : []).sort();
        if (dates.length > 0) data[targetDate.id] = dates.at(-1)!;
      }
      if (targetNotes && sourceNotes) {
        const notes = [...new Set(entry.contracts.flatMap((fact) => typeof fact.data[sourceNotes.id] === "string" && (fact.data[sourceNotes.id] as string).trim() ? [fact.data[sourceNotes.id] as string] : []))];
        if (notes.length > 0) data[targetNotes.id] = notes.join("；");
      }
      if (targetAttachment && sourceAttachment) {
        data[targetAttachment.id] = entry.contracts.flatMap((fact) => {
          const value = attachmentValues.get(fact.record.id)?.data[sourceAttachment.id];
          return Array.isArray(value) ? value : [];
        }) as JsonValue;
      }
      const statusLabel = isParticipant
        ? entry.contracts.length > 0 ? "已参编已签合同" : "已参编未签合同"
        : "已签合同但未列入参编名单";
      const status = statusOption(statusLabel);
      if (statusTarget && status) data[statusTarget.id] = status;
      const digest = createHash("sha256").update(`standard-participant:${key}`).digest("hex");
      const id = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-5${digest.slice(13, 16)}-a${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
      const dates = entry.contracts.flatMap((fact) => [fact.record.createdAt, fact.record.updatedAt]);
      const unit = entry.unitId ? unitById.get(entry.unitId) : undefined;
      const fallbackDate = importedAtByStandard.get(entry.standardId) ?? standard?.createdAt ?? unit?.createdAt ?? new Date(0);
      const createdAt = entry.contracts.length > 0 ? new Date(Math.min(...entry.contracts.map((fact) => fact.record.createdAt.getTime()))) : fallbackDate;
      const updatedAt = dates.length > 0 ? new Date(Math.max(...dates.map((date) => date.getTime()))) : fallbackDate;
      const shortName = unitShortField && unit ? jsonObject(unit.data)[unitShortField.id] : undefined;
      searchAliases.set(id, typeof shortName === "string" && shortName.trim() ? [shortName] : []);
      return {
        id,
        tableId,
        data,
        version: entry.contracts.length === 1 ? Number(entry.contracts[0]!.record.version) : 1,
        createdBy: null,
        updatedBy: null,
        createdAt,
        updatedAt,
        relationDisplay,
        sourceContracts: entry.contracts.map((fact) => ({ recordId: fact.record.id, version: Number(fact.record.version) })),
      };
    });
    rows.sort((left, right) => {
      const leftStandard = targetStandard ? String(left.data[targetStandard.id] ?? "") : "";
      const rightStandard = targetStandard ? String(right.data[targetStandard.id] ?? "") : "";
      if (leftStandard !== rightStandard) return leftStandard.localeCompare(rightStandard);
      const leftOrder = targetOrder && typeof left.data[targetOrder.id] === "number" ? left.data[targetOrder.id] as number : Number.MAX_SAFE_INTEGER;
      const rightOrder = targetOrder && typeof right.data[targetOrder.id] === "number" ? right.data[targetOrder.id] as number : Number.MAX_SAFE_INTEGER;
      if (leftOrder !== rightOrder) return leftOrder - rightOrder;
      const leftUnit = targetUnit ? String(left.data[targetUnit.id] ?? "") : "";
      const rightUnit = targetUnit ? String(right.data[targetUnit.id] ?? "") : "";
      return leftUnit.localeCompare(rightUnit);
    });
    return { rows, searchAliases };
  }

  private factRow(
    tableId: string,
    fact: FactRow,
    data: Record<string, JsonValue>,
    relationDisplay: Record<string, RelationDisplayState>,
    id = fact.record.id,
  ): DerivedRow {
    return {
      id,
      tableId,
      data,
      version: Number(fact.record.version),
      createdBy: fact.record.createdById,
      updatedBy: fact.record.updatedById,
      createdAt: fact.record.createdAt,
      updatedAt: fact.record.updatedAt,
      relationDisplay,
      sourceContracts: [{ recordId: fact.record.id, version: Number(fact.record.version) }],
    };
  }

  private inheritContractOwnerOptions(
    targetFields: Array<{ id: string; name: string; fieldType: string; options: Array<Record<string, unknown>> }>,
    sourceFields: Array<{ name: string; fieldType: string; options: Array<Record<string, unknown>> }>,
  ): void {
    const source = sourceFields.find((field) => field.name === "负责人" && field.fieldType === "single_select");
    const target = targetFields.find((field) => field.name === "负责人" && field.fieldType === "single_select");
    if (source && target) {
      target.options = source.options.map((option) => ({ ...option, fieldId: target.id }));
    }
  }

  private applySearch(
    rows: DerivedRow[],
    fields: Array<RecordField>,
    search?: string,
    aliases: ReadonlyMap<string, string[]> = new Map(),
  ): DerivedRow[] {
    const needle = search?.trim().toLocaleLowerCase("zh-CN");
    if (!needle) return rows;
    return rows.filter((row) =>
      fields.some((field) => this.displayValue(row, field).toLocaleLowerCase("zh-CN").includes(needle))
      || (aliases.get(row.id) ?? []).some((alias) => alias.toLocaleLowerCase("zh-CN").includes(needle)),
    );
  }

  private applyFilters(rows: DerivedRow[], fields: Array<RecordField>, filters: unknown[], conjunction: string): DerivedRow[] {
    if (conjunction !== "all" && conjunction !== "any") {
      throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_QUERY_CONFIGURATION", "Filter 组合方式必须为 all 或 any");
    }
    if (filters.length === 0) return rows;
    const byId = new Map(fields.map((field) => [field.id, field]));
    const predicates = filters.map((raw) => {
      const input = object(raw);
      const field = typeof input.fieldId === "string" ? byId.get(input.fieldId) : undefined;
      if (!field || typeof input.operator !== "string") {
        throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_FILTER", "派生表筛选字段不合法");
      }
      return (row: DerivedRow): boolean => this.matches(row, field, input.operator as string, input.value as JsonValue | undefined);
    });
    return rows.filter((row) => conjunction === "all" ? predicates.every((predicate) => predicate(row)) : predicates.some((predicate) => predicate(row)));
  }

  private matches(row: DerivedRow, field: RecordField, operator: string, expected?: JsonValue): boolean {
    const value = row.data[field.id];
    const blank = value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);
    if (operator === "is_empty") return blank;
    if (operator === "is_not_empty") return !blank;
    if (field.fieldType === "relation") {
      const actual = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
      const requested = Array.isArray(expected) ? expected.filter((item): item is string => typeof item === "string") : [];
      if (operator === "contains_any") return requested.some((id) => actual.includes(id));
      if (operator === "contains_all") return requested.every((id) => actual.includes(id));
      if (operator === "contains_none") return requested.every((id) => !actual.includes(id));
    }
    if (field.fieldType === "number" || field.fieldType === "currency") {
      const actual = numeric(value);
      const target = numeric(expected);
      return ({ equals: actual === target, not_equals: actual !== target, greater_than: actual > target, greater_than_or_equal: actual >= target, less_than: actual < target, less_than_or_equal: actual <= target })[operator] ?? false;
    }
    const actual = String(value ?? "");
    const target = String(expected ?? "");
    if (operator === "equals" || operator === "is") return actual === target;
    if (operator === "not_equals" || operator === "is_not") return actual !== target;
    if (operator === "contains") return actual.toLocaleLowerCase("zh-CN").includes(target.toLocaleLowerCase("zh-CN"));
    if (operator === "not_contains") return !actual.toLocaleLowerCase("zh-CN").includes(target.toLocaleLowerCase("zh-CN"));
    if (operator === "before") return actual < target;
    if (operator === "after") return actual > target;
    if (operator === "on_or_before") return actual <= target;
    if (operator === "on_or_after") return actual >= target;
    return false;
  }

  private applySort(
    rows: DerivedRow[],
    fields: Array<RecordField>,
    groups: unknown[],
    sorts: unknown[],
    tableName: string,
    aggregateSort?: unknown,
  ): DerivedRow[] {
    const groupRules = groups ?? [];
    const sortRules = sorts ?? [];
    if (groupRules.length === 0 && sortRules.length === 0 && aggregateSort === undefined) return rows;
    const byId = new Map(fields.map((field) => [field.id, field]));
    const entries = [...groupRules, ...sortRules].map((raw): DerivedSort => {
      const input = object(raw);
      const field = typeof input.fieldId === "string" ? byId.get(input.fieldId) : undefined;
      if (!field || (input.direction !== "asc" && input.direction !== "desc")) {
        throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_SORT", "派生表排序字段不合法");
      }
      return { fieldId: field.id, direction: input.direction };
    });
    const aggregate = object(aggregateSort);
    const aggregateField = typeof aggregate.field === "string" ? aggregate.field : undefined;
    const aggregateKey = (aggregate.key as AggregateSortKey | undefined) ?? (
      aggregate.aggregation === "sum"
        ? ({ contractAmount: "contract_amount_sum", receivedAmount: "received_amount_sum", paidAmount: "received_amount_sum" } as const)[aggregateField as "contractAmount" | "receivedAmount" | "paidAmount"]
        : undefined
    );
    const hasAggregate = aggregateSort !== undefined;
    if (hasAggregate && (tableName !== STANDARD_MANAGEMENT_TABLES.customers && tableName !== STANDARD_MANAGEMENT_TABLES.contractManagement)) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_SORT", "统计值排序仅适用于业务管理表");
    }
    if (hasAggregate && (!AGGREGATE_SORT_KEYS.includes(aggregateKey!) || (aggregate.direction !== "asc" && aggregate.direction !== "desc"))) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_SORT", "统计值排序配置不合法");
    }
    const aggregateValue = (row: DerivedRow): number => {
      // Group record counts are based on derived rows (the same units shown by
      // the grid), while amount metrics use the already-derived row value.
      if (aggregateKey === "record_count") return 1;
      const fieldName = aggregateKey === "received_amount_sum" ? "已支付金额" : "合同金额";
      const field = fields.find((candidate) => candidate.name === fieldName);
      return field ? numeric(row.data[field.id]) : 0;
    };
    const groupAggregateValues = new Map<string, number>();
    const groupKey = (row: DerivedRow): string => groupRules
      .map((raw) => {
        const input = object(raw);
        const fieldId = typeof input.fieldId === "string" ? input.fieldId : "";
        return `${fieldId}:${JSON.stringify(row.data[fieldId] ?? null)}`;
      })
      .join("\u001f");
    if (hasAggregate && groupRules.length > 0) {
      for (const row of rows) {
        const key = groupKey(row);
        groupAggregateValues.set(key, (groupAggregateValues.get(key) ?? 0) + aggregateValue(row));
      }
    }
    return [...rows].sort((left, right) => {
      if (hasAggregate) {
        const compared = (groupRules.length > 0
          ? groupAggregateValues.get(groupKey(left)) ?? 0
          : aggregateValue(left)) - (groupRules.length > 0
          ? groupAggregateValues.get(groupKey(right)) ?? 0
          : aggregateValue(right));
        if (compared !== 0) return aggregate.direction === "asc" ? compared : -compared;
      }
      for (const entry of entries) {
        const field = byId.get(entry.fieldId)!;
        const leftRaw = left.data[field.id];
        const rightRaw = right.data[field.id];
        const leftBlank = leftRaw === null || leftRaw === undefined || leftRaw === "";
        const rightBlank = rightRaw === null || rightRaw === undefined || rightRaw === "";
        if (leftBlank !== rightBlank) return leftBlank ? 1 : -1;
        if (leftBlank && rightBlank) continue;
        const a = field.fieldType === "number" || field.fieldType === "currency" ? numeric(leftRaw) : this.displayValue(left, field);
        const b = field.fieldType === "number" || field.fieldType === "currency" ? numeric(rightRaw) : this.displayValue(right, field);
        const compared = typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), "zh-CN");
        if (compared !== 0) return entry.direction === "asc" ? compared : -compared;
      }
      return 0;
    });
  }

  private displayValue(row: DerivedRow, field: RecordField): string {
    if (field.fieldType === "relation") {
      return (row.relationDisplay?.[field.id]?.values ?? []).map((value) => value.label).join("、");
    }
    if (field.fieldType === "single_select") {
      return field.options.find((option) => option.id === row.data[field.id])?.label ?? "";
    }
    const value = row.data[field.id];
    return Array.isArray(value) ? value.join("、") : String(value ?? "");
  }

  private derivedId(tableId: string, sourceId: string): string {
    const bytes = createHash("sha256").update(`${tableId}\u0000${sourceId}`).digest().subarray(0, 16);
    bytes[6] = (bytes[6]! & 0x0f) | 0x50;
    bytes[8] = (bytes[8]! & 0x3f) | 0x80;
    const hex = bytes.toString("hex");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
}
