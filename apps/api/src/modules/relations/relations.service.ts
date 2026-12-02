import { HttpStatus, Injectable } from "@nestjs/common";

import type { JsonValue, RelationDisplayState, RelationFieldConfig } from "@internal-multitable/shared";

import { ApiException } from "../../common/api.exception";
import type { Prisma } from "../../generated/prisma/client";
import type { AuthUserDto } from "../auth/auth.types";
import { PermissionService } from "../permissions/permissions.service";
import type { RecordField } from "../records/records.repository";
import { RecordDisplayService } from "./record-display.service";
import { RelationsRepository } from "./relations.repository";

export interface PreparedRelationChange { field: RecordField; targetIds: string[]; }
export interface RelationMaterialization { data: Record<string, JsonValue>; relationDisplay: Record<string, RelationDisplayState>; }

@Injectable()
export class RelationsService {
  constructor(private readonly repository: RelationsRepository, private readonly permissions: PermissionService, private readonly display: RecordDisplayService) {}

  config(field: Pick<RecordField, "id" | "fieldType" | "config">): RelationFieldConfig {
    if (field.fieldType !== "relation" || typeof field.config !== "object" || field.config === null || Array.isArray(field.config)) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "RELATION_CONFIG_INVALID", "关联字段配置不合法", { fieldId: field.id });
    }
    const config = field.config as Record<string, unknown>;
    if (typeof config.targetTableId !== "string" || typeof config.multiple !== "boolean") {
      throw new ApiException(HttpStatus.BAD_REQUEST, "RELATION_CONFIG_INVALID", "关联字段配置不合法", { fieldId: field.id });
    }
    return { targetTableId: config.targetTableId, multiple: config.multiple };
  }

  async prepare(field: RecordField, value: JsonValue | undefined, user: AuthUserDto, sourceRecordId: string | undefined, transaction: Prisma.TransactionClient): Promise<PreparedRelationChange> {
    if (field.readonly) throw new ApiException(HttpStatus.BAD_REQUEST, "READONLY_FIELD_WRITE", "只读字段不能通过 Record API 写入", { fieldId: field.id, fieldName: field.name });
    const config = this.config(field);
    const targetIds = value === undefined || value === null ? [] : config.multiple ? value as string[] : [value as string];
    if (!user.isAdmin && !(await this.permissions.canViewTable(user.id, config.targetTableId))) {
      throw new ApiException(HttpStatus.FORBIDDEN, "RELATION_TARGET_FORBIDDEN", "无权访问关联目标数据表", { fieldId: field.id });
    }
    const targetTable = await this.repository.findActiveTable(config.targetTableId, transaction);
    if (!targetTable) throw new ApiException(HttpStatus.NOT_FOUND, "RELATION_TARGET_TABLE_NOT_FOUND", "关联目标数据表不存在或已删除");
    const existing = sourceRecordId ? await this.repository.listFieldEdges(sourceRecordId, field.id, transaction) : [];
    const historical = new Set(existing.map((edge) => edge.targetRecordId));
    const records = await this.repository.findRecords(targetIds, transaction);
    const byId = new Map(records.map((record) => [record.id, record]));
    for (const targetId of targetIds) {
      const target = byId.get(targetId);
      if (!target) throw new ApiException(HttpStatus.NOT_FOUND, "RELATION_TARGET_NOT_FOUND", "关联目标 Record 不存在", { targetRecordId: targetId });
      if (target.tableId !== config.targetTableId) throw new ApiException(HttpStatus.BAD_REQUEST, "RELATION_TARGET_TABLE_MISMATCH", "关联目标 Record 不属于配置的目标表", { targetRecordId: targetId });
      if (target.deletedAt !== null && !historical.has(targetId)) throw new ApiException(HttpStatus.BAD_REQUEST, "RELATION_TARGET_DELETED", "已删除 Record 不能新建关联", { targetRecordId: targetId });
    }
    return { field, targetIds };
  }

  async replace(sourceRecordId: string, changes: PreparedRelationChange[], transaction: Prisma.TransactionClient): Promise<void> {
    for (const change of changes) {
      await this.repository.softDeleteFieldEdges(sourceRecordId, change.field.id, new Date(), transaction);
      for (const [position, targetRecordId] of change.targetIds.entries()) {
        const previous = await this.repository.findLatestEdge(sourceRecordId, change.field.id, targetRecordId, transaction);
        if (previous) await this.repository.restoreEdge(previous.id, position, transaction);
        else await this.repository.createEdge(sourceRecordId, change.field.id, targetRecordId, position, transaction);
      }
    }
  }

  getActiveEdges(sourceRecordId: string, sourceFieldId: string, transaction: Prisma.TransactionClient) {
    return this.repository.listFieldEdges(sourceRecordId, sourceFieldId, transaction);
  }

  async relationData(
    recordIds: string[],
    fields: RecordField[],
    transaction: Prisma.TransactionClient,
  ): Promise<Map<string, Record<string, JsonValue>>> {
    const relationFields = fields.filter((field) => field.fieldType === "relation");
    const result = new Map(recordIds.map((recordId) => [recordId, {} as Record<string, JsonValue>]));
    if (recordIds.length === 0 || relationFields.length === 0) return result;
    const edges = await this.repository.listEdges(
      recordIds,
      relationFields.map((field) => field.id),
      transaction,
    );
    const fieldsById = new Map(relationFields.map((field) => [field.id, field]));
    for (const recordId of recordIds) {
      const data = result.get(recordId)!;
      for (const field of relationFields) {
        const values = edges
          .filter((edge) => edge.sourceRecordId === recordId && edge.sourceFieldId === field.id)
          .sort((left, right) => left.position - right.position || left.createdAt.getTime() - right.createdAt.getTime() || left.id.localeCompare(right.id))
          .map((edge) => edge.targetRecordId);
        if (values.length === 0) continue;
        const config = this.config(fieldsById.get(field.id)!);
        data[field.id] = config.multiple ? values : values[0]!;
      }
    }
    return result;
  }

  async materialize(recordIds: string[], fields: RecordField[], user: AuthUserDto, transaction?: Prisma.TransactionClient): Promise<Map<string, RelationMaterialization>> {
    const relationFields = fields.filter((field) => field.fieldType === "relation");
    const result = new Map(recordIds.map((id) => [id, { data: {}, relationDisplay: {} } as RelationMaterialization]));
    if (recordIds.length === 0 || relationFields.length === 0) return result;
    const edges = await this.repository.listEdges(recordIds, relationFields.map((field) => field.id), transaction);
    const targets = await this.repository.findRecords([...new Set(edges.map((edge) => edge.targetRecordId))], transaction);
    const targetById = new Map(targets.map((record) => [record.id, record]));
    const permissionByTable = new Map<string, boolean>();
    const fieldsByTable = new Map<string, Awaited<ReturnType<RelationsRepository["listFields"]>>>();
    for (const field of relationFields) {
      const targetTableId = this.config(field).targetTableId;
      if (!permissionByTable.has(targetTableId)) permissionByTable.set(targetTableId, user.isAdmin || await this.permissions.canViewTable(user.id, targetTableId));
      if (permissionByTable.get(targetTableId) && !fieldsByTable.has(targetTableId)) fieldsByTable.set(targetTableId, await this.repository.listFields(targetTableId, transaction));
    }
    for (const field of relationFields) {
      const config = this.config(field);
      const accessible = permissionByTable.get(config.targetTableId) === true;
      for (const recordId of recordIds) {
        const state = result.get(recordId)!;
        if (!accessible) { state.relationDisplay[field.id] = { accessible: false, values: [] }; continue; }
        const fieldEdges = edges.filter((edge) => edge.sourceRecordId === recordId && edge.sourceFieldId === field.id);
        const targetFields = fieldsByTable.get(config.targetTableId) ?? [];
        const values = fieldEdges.map((edge) => {
          const target = targetById.get(edge.targetRecordId);
          if (!target) return { recordId: edge.targetRecordId, label: "未知关联记录", isDeleted: false };
          const primaryFieldId = targetFields[0]?.table?.primaryFieldId ?? null;
          return { recordId: target.id, label: this.resolveTargetDisplay(target.id, target.data, targetFields, config.targetTableId, primaryFieldId), isDeleted: target.deletedAt !== null };
        });
        state.relationDisplay[field.id] = { accessible: true, values };
        if (values.length > 0) state.data[field.id] = config.multiple ? values.map((value) => value.recordId) : values[0]!.recordId;
      }
    }
    return result;
  }

  async options(
    fieldId: string,
    search: string | undefined,
    limit: number,
    offset: number,
    includeRecordIds: string[],
    user: AuthUserDto,
  ) {
    const field = await this.repository.findActiveField(fieldId);
    if (!field || field.fieldType !== "relation") throw new ApiException(HttpStatus.NOT_FOUND, "RELATION_FIELD_NOT_FOUND", "关联字段不存在或已删除");
    const config = this.config(field as unknown as RecordField);
    if (!user.isAdmin) {
      await this.permissions.requireView(user.id, field.tableId);
      if (!(await this.permissions.canViewTable(user.id, config.targetTableId))) throw new ApiException(HttpStatus.FORBIDDEN, "RELATION_TARGET_FORBIDDEN", "无权访问关联目标数据表");
    }
    const table = await this.repository.findActiveTable(config.targetTableId);
    if (!table || !table.primaryFieldId) throw new ApiException(HttpStatus.NOT_FOUND, "RELATION_TARGET_TABLE_NOT_FOUND", "关联目标数据表不存在或已删除");
    const [page, fields, selectedRecords] = await Promise.all([
      this.repository.listOptionRecords(table.id, table.primaryFieldId, search, limit, offset),
      this.repository.listFields(table.id),
      this.repository.findRecords(includeRecordIds),
    ]);
    const toOption = (record: (typeof selectedRecords)[number]) => ({
      recordId: record.id,
      label: this.resolveTargetDisplay(
        record.id,
        record.data,
        fields,
        table.id,
        table.primaryFieldId,
      ),
      isDeleted: record.deletedAt !== null,
    });
    return {
      items: page.items.map(toOption),
      selectedItems: includeRecordIds.flatMap((recordId) => {
        const record = selectedRecords.find(
          (candidate) => candidate.id === recordId && candidate.tableId === table.id,
        );
        return record ? [toOption(record)] : [];
      }),
      total: page.total,
      limit,
      offset,
    };
  }

  private resolveTargetDisplay(recordId: string, input: Prisma.JsonValue, fields: Awaited<ReturnType<RelationsRepository["listFields"]>>, tableId: string, primaryFieldId?: string | null): string {
    const tableFields = fields.filter((field) => field.tableId === tableId);
    const inferredPrimary = primaryFieldId ?? tableFields.find((field) => field.position === 0)?.id ?? null;
    const data = typeof input === "object" && input !== null && !Array.isArray(input) ? input as Record<string, JsonValue> : {};
    return this.display.resolve(recordId, data, inferredPrimary, tableFields);
  }
}
