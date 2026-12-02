import { randomUUID } from "node:crypto";

import { HttpStatus, Injectable } from "@nestjs/common";

import type { JsonValue } from "@internal-multitable/shared";

import { normalizeBusinessRelationText } from "../../../business/business-relation-matching";
import { ApiException } from "../../../common/api.exception";
import { PrismaService } from "../../../database/prisma.service";
import type { Prisma } from "../../../generated/prisma/client";
import type { AuthUserDto } from "../../auth/auth.types";
import { PermissionService } from "../../permissions/permissions.service";
import type { AdminActionContext } from "../../users/users.service";
import type { ParticipantImportCommitDto, ParticipantImportPreviewDto, ParticipantImportSourceType } from "./dto/participant-import.dto";
import { parseParticipantNames } from "./participant-list.parser";
import { STANDARD_MANAGEMENT_TABLES } from "./standard-management.service";

type DatabaseClient = PrismaService | Prisma.TransactionClient;

const MAX_PARTICIPANT_NAMES = 500;
const IMPORT_FIELDS = ["导入任务", "标准名称", "原始参编单位名单", "处理状态", "导入批次号", "生成记录数", "处理说明"] as const;

interface BusinessTable {
  id: string;
  name: string;
  primaryFieldId: string | null;
}

interface BusinessField {
  id: string;
  tableId: string;
  name: string;
  fieldType: string;
  config: Prisma.JsonValue;
}

interface ImportState {
  standards: BusinessTable & { primaryFieldId: string };
  imports: BusinessTable & { primaryFieldId: string };
  standardFields: Map<string, BusinessField>;
  importFields: Map<string, BusinessField>;
}

export type ParticipantImportStatus = "NEW_PARTICIPANT" | "ALREADY_PARTICIPANT" | "DUPLICATE_INPUT";

export interface ParticipantImportItem {
  originalName: string;
  cleanedName: string;
  status: ParticipantImportStatus;
  originalOrder: number | null;
}

export interface ParticipantImportStandard {
  standardId: string;
  standardName: string;
  standardCode: string | null;
  participantUnitCount: number;
  currentVersion: number;
  listStatus: "NOT_IMPORTED" | "IMPORTED";
  currentVersionImportedAt: Date | null;
  currentVersionImportedBy: string | null;
}

export interface ParticipantImportChanges {
  currentCount: number;
  nextCount: number;
  added: Array<{ name: string; order: number }>;
  removed: Array<{ name: string; previousOrder: number | null }>;
  reordered: Array<{ name: string; previousOrder: number; nextOrder: number }>;
  unchangedCount: number;
}

export interface ParticipantImportPreview {
  standard: ParticipantImportStandard;
  parsedCount: number;
  newParticipantCount: number;
  duplicateInputCount: number;
  alreadyParticipantCount: number;
  changes: ParticipantImportChanges;
  items: ParticipantImportItem[];
}

function jsonObject(value: Prisma.JsonValue): Record<string, JsonValue> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, JsonValue>
    : {};
}

function configObject(value: Prisma.JsonValue): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function text(value: JsonValue | undefined): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function permissionRank(permission: string | undefined): number {
  return ({ unauthorized: 0, view: 1, edit: 2, manage: 3 })[permission ?? "unauthorized"] ?? 0;
}

@Injectable()
export class ParticipantImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly permissions: PermissionService,
  ) {}

  async standard(standardId: string, user: AuthUserDto): Promise<ParticipantImportStandard> {
    const state = await this.resolveState(this.prisma);
    await this.authorizePreview(user, state);
    return this.resolveStandard(this.prisma, state, standardId);
  }

  async preview(input: ParticipantImportPreviewDto, user: AuthUserDto): Promise<ParticipantImportPreview> {
    const state = await this.resolveState(this.prisma);
    await this.authorizePreview(user, state);
    return this.buildPreview(this.prisma, state, input.standardId, input.rawText);
  }

  commit(input: ParticipantImportCommitDto, user: AuthUserDto, context: AdminActionContext) {
    return this.prisma.$transaction(async (transaction) => {
      const sourceType: ParticipantImportSourceType = input.sourceType ?? "paste";
      const state = await this.resolveState(transaction);
      await this.authorizeInTransaction(transaction, user.id, state);
      let preview = await this.buildPreview(transaction, state, input.standardId, input.rawText);
      await transaction.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`participant-list-standard:${preview.standard.standardId}`}, 0))`;
      preview = await this.buildPreview(transaction, state, input.standardId, input.rawText);
      if (input.expectedCurrentVersion !== preview.standard.currentVersion) {
        throw new ApiException(
          HttpStatus.CONFLICT,
          "PARTICIPANT_LIST_VERSION_CONFLICT",
          "参编名单已被其他用户更新，请重新加载最新版本后再提交。",
          { expectedVersion: input.expectedCurrentVersion, currentVersion: preview.standard.currentVersion },
        );
      }

      const members = preview.items
        .filter((item) => item.status !== "DUPLICATE_INPUT")
        .map((item) => ({ participantName: item.cleanedName, participantKey: normalizeBusinessRelationText(item.cleanedName), originalOrder: item.originalOrder! }));
      if (members.length !== preview.parsedCount) {
        throw new ApiException(HttpStatus.CONFLICT, "PARTICIPANT_IMPORT_INCOMPLETE", "参编单位解析结果不完整，请重新预览");
      }

      const nextVersion = preview.standard.currentVersion + 1;
      const versionRow = await transaction.participantListVersion.create({
        data: {
          standardId: preview.standard.standardId,
          version: nextVersion,
          isCurrent: false,
          sourceType,
          rawText: input.rawText,
          importedById: context.actorUserId,
        },
      });
      await transaction.participantListMember.createMany({
        data: members.map((member) => ({ versionId: versionRow.id, ...member })),
      });
      await transaction.participantListVersion.updateMany({
        where: { standardId: preview.standard.standardId, isCurrent: true },
        data: { isCurrent: false },
      });
      await transaction.participantListVersion.update({ where: { id: versionRow.id }, data: { isCurrent: true } });

      const importRows = await transaction.record.findMany({
        where: { tableId: state.imports.id, deletedAt: null },
        select: { data: true },
      });
      const batchField = state.importFields.get("导入批次号");
      const batchNumber = batchField
        ? importRows.reduce((maximum, record) => {
            const value = jsonObject(record.data)[batchField.id];
            return typeof value === "number" && Number.isFinite(value) ? Math.max(maximum, value) : maximum;
          }, 0) + 1
        : 1;
      const historyId = randomUUID();
      const historyData: Record<string, JsonValue> = {};
      const setHistory = (name: string, value: JsonValue): void => {
        const field = state.importFields.get(name);
        if (field) historyData[field.id] = value;
      };
      const now = new Date();
      setHistory("导入任务", `${preview.standard.standardName}参编名单 ${now.toISOString().slice(0, 19).replace("T", " ")}`);
      setHistory("原始参编单位名单", input.rawText);
      setHistory("处理状态", "已处理");
      setHistory("导入批次号", batchNumber);
      setHistory("生成记录数", members.length);
      setHistory("处理说明", `完整名单 V${nextVersion}；来源 ${sourceType}；识别 ${preview.parsedCount}；新增 ${preview.changes.added.length}；移出 ${preview.changes.removed.length}；保留 ${preview.changes.unchangedCount}；输入重复 ${preview.duplicateInputCount}；不写入单位信息库`);
      await transaction.record.create({
        data: {
          id: historyId,
          tableId: state.imports.id,
          data: historyData as Prisma.InputJsonObject,
          version: 1,
          createdById: context.actorUserId,
          updatedById: context.actorUserId,
        },
      });
      const importStandardField = state.importFields.get("标准名称")!;
      await transaction.recordRelation.create({
        data: {
          sourceRecordId: historyId,
          sourceFieldId: importStandardField.id,
          targetRecordId: preview.standard.standardId,
          position: 0,
        },
      });
      await transaction.auditLog.create({
        data: {
          action: "IMPORT",
          userId: context.actorUserId,
          tableId: state.imports.id,
          recordId: historyId,
          afterData: {
            batchId: historyId,
            standardId: preview.standard.standardId,
            sourceType,
            rawText: input.rawText,
            parsedCount: preview.parsedCount,
            participantNames: members.map((member) => member.participantName),
            addedParticipantCount: preview.changes.added.length,
            removedParticipantCount: preview.changes.removed.length,
            batchDuplicateCount: preview.duplicateInputCount,
            listVersion: nextVersion,
          },
          ipAddress: context.ipAddress,
          metadata: {
            entityType: "participant_import",
            eventType: "PARTICIPANT_LIST_VERSION_COMMITTED",
            standardId: preview.standard.standardId,
            sourceType,
            parsedCount: preview.parsedCount,
            addedParticipantCount: preview.changes.added.length,
            removedParticipantCount: preview.changes.removed.length,
            batchDuplicateCount: preview.duplicateInputCount,
            listVersion: nextVersion,
          },
        },
      });

      return {
        historyRecordId: historyId,
        standard: preview.standard,
        parsedCount: preview.parsedCount,
        participantNames: members.map((member) => member.participantName),
        newParticipantCount: preview.newParticipantCount,
        addedParticipantCount: preview.changes.added.length,
        duplicateInputCount: preview.duplicateInputCount,
        alreadyParticipantCount: preview.alreadyParticipantCount,
        sourceType,
        version: nextVersion,
        removedParticipantCount: preview.changes.removed.length,
        changes: preview.changes,
      };
    }, { isolationLevel: "Serializable", maxWait: 10_000, timeout: 60_000 });
  }

  private async buildPreview(
    client: DatabaseClient,
    state: ImportState,
    standardId: string,
    rawText: string,
  ): Promise<ParticipantImportPreview> {
    const standard = await this.resolveStandard(client, state, standardId);
    const parsed = parseParticipantNames(rawText);
    if (parsed.names.length === 0) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "PARTICIPANT_IMPORT_EMPTY", "参编单位名单不能为空");
    }
    if (parsed.names.length > MAX_PARTICIPANT_NAMES) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "PARTICIPANT_IMPORT_TOO_LARGE", `一次最多导入 ${MAX_PARTICIPANT_NAMES} 个单位`);
    }
    const currentVersion = await client.participantListVersion.findFirst({
      where: { standardId: standard.standardId, isCurrent: true },
      include: { members: true },
    });
    const currentByKey = new Map((currentVersion?.members ?? []).map((member) => [
      normalizeBusinessRelationText(member.participantName),
      { name: member.participantName, order: member.originalOrder },
    ] as const));
    let nextOrder = 0;
    const items = parsed.entries.map((entry) => {
      if (entry.duplicateInput) {
        return {
          originalName: entry.originalName,
          cleanedName: entry.cleanedName,
          status: "DUPLICATE_INPUT" as const,
          originalOrder: null,
        };
      }
      nextOrder += 1;
      const key = normalizeBusinessRelationText(entry.cleanedName);
      return {
        originalName: entry.originalName,
        cleanedName: entry.cleanedName,
        status: currentByKey.has(key) ? "ALREADY_PARTICIPANT" as const : "NEW_PARTICIPANT" as const,
        originalOrder: nextOrder,
      };
    });
    const effective = items.filter((item) => item.status !== "DUPLICATE_INPUT");
    const nextByKey = new Map(effective.map((item) => [
      normalizeBusinessRelationText(item.cleanedName),
      { name: item.cleanedName, order: item.originalOrder! },
    ] as const));
    const added = [...nextByKey.entries()].flatMap(([key, member]) => currentByKey.has(key) ? [] : [member]);
    const removed = [...currentByKey.entries()].flatMap(([key, member]) => nextByKey.has(key) ? [] : [{ name: member.name, previousOrder: member.order }]);
    const reordered = [...nextByKey.entries()].flatMap(([key, member]) => {
      const previous = currentByKey.get(key);
      return previous?.order !== null && previous?.order !== undefined && previous.order !== member.order
        ? [{ name: member.name, previousOrder: previous.order, nextOrder: member.order }]
        : [];
    });
    const sharedCount = [...nextByKey.keys()].filter((key) => currentByKey.has(key)).length;
    return {
      standard,
      parsedCount: parsed.names.length,
      newParticipantCount: effective.filter((item) => item.status === "NEW_PARTICIPANT").length,
      duplicateInputCount: parsed.duplicateInputCount,
      alreadyParticipantCount: effective.filter((item) => item.status === "ALREADY_PARTICIPANT").length,
      changes: {
        currentCount: currentByKey.size,
        nextCount: nextByKey.size,
        added,
        removed,
        reordered,
        unchangedCount: Math.max(0, sharedCount - reordered.length),
      },
      items,
    };
  }

  private async resolveStandard(client: DatabaseClient, state: ImportState, standardId: string): Promise<ParticipantImportStandard> {
    const standard = await client.record.findFirst({
      where: { id: standardId, tableId: state.standards.id, deletedAt: null },
      select: { id: true, data: true },
    });
    if (!standard) {
      throw new ApiException(HttpStatus.NOT_FOUND, "PARTICIPANT_IMPORT_STANDARD_NOT_FOUND", "所选标准不存在或已删除", { standardId });
    }
    const currentVersion = await client.participantListVersion.findFirst({
      where: { standardId: standard.id, isCurrent: true },
      include: { members: { select: { id: true } }, importedBy: { select: { displayName: true } } },
    });
    const data = jsonObject(standard.data);
    const codeField = state.standardFields.get("标准编号");
    return {
      standardId: standard.id,
      standardName: text(data[state.standards.primaryFieldId]) ?? "未命名标准",
      standardCode: codeField ? text(data[codeField.id]) : null,
      participantUnitCount: currentVersion?.members.length ?? 0,
      currentVersion: currentVersion?.version ?? 0,
      listStatus: currentVersion ? "IMPORTED" : "NOT_IMPORTED",
      currentVersionImportedAt: currentVersion?.importedAt ?? null,
      currentVersionImportedBy: currentVersion?.importedBy?.displayName ?? null,
    };
  }

  private async resolveState(client: DatabaseClient): Promise<ImportState> {
    const names = [STANDARD_MANAGEMENT_TABLES.standards, STANDARD_MANAGEMENT_TABLES.participantImports];
    const tables = await client.dataTable.findMany({
      where: { name: { in: names }, deletedAt: null },
      select: { id: true, name: true, primaryFieldId: true },
    });
    const one = (name: string): BusinessTable => {
      const matches = tables.filter((table) => table.name === name);
      if (matches.length !== 1) throw new ApiException(HttpStatus.CONFLICT, "BUSINESS_CONFIGURATION_INVALID", `${name}配置不完整`);
      return matches[0]!;
    };
    const standards = one(STANDARD_MANAGEMENT_TABLES.standards);
    const imports = one(STANDARD_MANAGEMENT_TABLES.participantImports);
    if (!standards.primaryFieldId || !imports.primaryFieldId) {
      throw new ApiException(HttpStatus.CONFLICT, "BUSINESS_CONFIGURATION_INVALID", "标准库或参编名单导入表缺少主字段");
    }
    const fields = await client.dataField.findMany({
      where: { tableId: { in: tables.map((table) => table.id) }, deletedAt: null },
      select: { id: true, tableId: true, name: true, fieldType: true, config: true },
    });
    const fieldMap = (tableId: string) => new Map(fields.filter((field) => field.tableId === tableId).map((field) => [field.name, field]));
    const standardFields = fieldMap(standards.id);
    const importFields = fieldMap(imports.id);
    for (const name of IMPORT_FIELDS) {
      if (!importFields.has(name)) throw new ApiException(HttpStatus.CONFLICT, "BUSINESS_CONFIGURATION_INVALID", `参编名单导入表缺少${name}字段`);
    }
    const importStandard = importFields.get("标准名称")!;
    const importConfig = configObject(importStandard.config);
    if (importStandard.fieldType !== "relation" || importConfig.targetTableId !== standards.id || importConfig.multiple !== false) {
      throw new ApiException(HttpStatus.CONFLICT, "BUSINESS_CONFIGURATION_INVALID", "参编名单导入表的标准字段配置不正确");
    }
    return {
      standards: standards as ImportState["standards"],
      imports: imports as ImportState["imports"],
      standardFields,
      importFields,
    };
  }

  async assertPreviewAccess(user: AuthUserDto): Promise<void> {
    const state = await this.resolveState(this.prisma);
    await this.authorizePreview(user, state);
  }

  private async authorizePreview(user: AuthUserDto, state: ImportState): Promise<void> {
    if (user.isAdmin) return;
    const [importView, standardView] = await Promise.all([
      this.permissions.canViewTable(user.id, state.imports.id),
      this.permissions.canViewTable(user.id, state.standards.id),
    ]);
    if (!importView || !standardView) {
      throw new ApiException(
        HttpStatus.FORBIDDEN,
        "PARTICIPANT_IMPORT_FORBIDDEN",
        "参编名单预览需要导入表和标准库查看权限",
        { importView, standardView },
      );
    }
  }

  private async authorizeInTransaction(transaction: Prisma.TransactionClient, userId: string, state: ImportState): Promise<void> {
    const actor = await transaction.user.findFirst({ where: { id: userId, status: "active", deletedAt: null }, select: { isAdmin: true } });
    if (!actor) throw new ApiException(HttpStatus.FORBIDDEN, "PARTICIPANT_IMPORT_FORBIDDEN", "当前账号不能执行参编名单导入");
    if (actor.isAdmin) return;
    const requirements = [
      { tableId: state.imports.id, permission: "edit" },
      { tableId: state.standards.id, permission: "edit" },
    ];
    const stored = await transaction.tablePermission.findMany({
      where: { userId, tableId: { in: requirements.map((requirement) => requirement.tableId) } },
      select: { tableId: true, permission: true },
    });
    const granted = new Map(stored.map((permission) => [permission.tableId, permission.permission]));
    if (requirements.some((requirement) => permissionRank(granted.get(requirement.tableId)) < permissionRank(requirement.permission))) {
      throw new ApiException(HttpStatus.FORBIDDEN, "PARTICIPANT_IMPORT_FORBIDDEN", "正式导入需要导入表和标准库编辑权限");
    }
  }
}
