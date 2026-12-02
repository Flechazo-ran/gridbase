import { randomUUID } from "node:crypto";

import { HttpStatus, Injectable } from "@nestjs/common";

import type { JsonValue } from "@internal-multitable/shared";

import { ApiException } from "../../common/api.exception";
import type { Prisma } from "../../generated/prisma/client";
import { AuditWriter } from "../audit/audit-writer.service";
import type { AuthUserDto } from "../auth/auth.types";
import { PermissionService } from "../permissions/permissions.service";
import { RelationsService, type PreparedRelationChange } from "../relations/relations.service";
import { FormulaEvaluationService } from "../formulas/formula-evaluation.service";
import { ComputedFieldsService } from "../computed/computed-fields.service";
import { AttachmentMaterializerService } from "../attachments/attachment-materializer.service";
import { StandardManagementService } from "../business/standard-management/standard-management.service";
import {
  contractRequiredMessage,
  isContractRequiredField,
  isContractRequiredValueBlank,
} from "../business/contract-required-fields";
import {
  FieldValueValidator,
  type NormalizedFieldValue,
} from "../record-validation/field-value.validator";
import type { AdminActionContext } from "../users/users.service";
import type { BatchDeleteRecordsDto } from "./dto/batch-delete-records.dto";
import type {
  BatchWriteCreateDto,
  BatchWriteRecordsDto,
  BatchWriteUpdateDto,
} from "./dto/batch-write-records.dto";
import type { CreateRecordDto } from "./dto/create-record.dto";
import type { ListRecordsDto } from "./dto/list-records.dto";
import type {
  BatchDeleteRecordsResponseDto,
  BatchWriteRecordsResponseDto,
  RecordListResponseDto,
  RecordResponseDto,
} from "./dto/record-response.dto";
import type { UpdateCellDto } from "./dto/update-cell.dto";
import type { UpdateRecordDto } from "./dto/update-record.dto";
import {
  RecordsRepository,
  type RecordField,
  type StoredRecord,
} from "./records.repository";

type RawRecordData = Record<string, JsonValue>;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface NormalizedChange {
  field: RecordField;
  result: NormalizedFieldValue;
}

interface PreparedBatchUpdate {
  input: BatchWriteUpdateDto;
  record: StoredRecord;
  before: RawRecordData;
  after: RawRecordData;
  changes: NormalizedChange[];
  relationChanges: PreparedRelationChange[];
}

interface PreparedBatchCreate {
  input: BatchWriteCreateDto;
  data: RawRecordData;
  changes: NormalizedChange[];
  relationChanges: PreparedRelationChange[];
}

@Injectable()
export class RecordsService {
  constructor(
    private readonly repository: RecordsRepository,
    private readonly validator: FieldValueValidator,
    private readonly permissionService: PermissionService,
    private readonly auditWriter: AuditWriter,
    private readonly relationsService: RelationsService,
    private readonly formulas: FormulaEvaluationService,
    private readonly computedFields: ComputedFieldsService,
    private readonly attachments: AttachmentMaterializerService,
    private readonly standardManagement: StandardManagementService,
  ) {}

  async list(
    tableId: string,
    query: ListRecordsDto,
    user: AuthUserDto,
  ): Promise<RecordListResponseDto> {
    await this.requireTable(tableId);
    await this.requireRead(user, tableId);
    const derived = await this.standardManagement.queryDerived(tableId, {
      search: query.search,
      limit: query.limit,
      offset: query.offset,
    }, user);
    if (derived) return derived as unknown as RecordListResponseDto;
    const fields = await this.repository.listActiveFields(tableId);
    const relationTargetTableIds = [
      ...new Set(
        fields
          .filter((field) => field.fieldType === "relation")
          .flatMap((field) => {
            if (
              typeof field.config !== "object" ||
              field.config === null ||
              Array.isArray(field.config)
            ) {
              return [];
            }
            const targetTableId = (field.config as Record<string, unknown>).targetTableId;
            return typeof targetTableId === "string" ? [targetTableId] : [];
          }),
      ),
    ];
    const searchableRelationTargetTableIds = user.isAdmin
      ? relationTargetTableIds
      : (
          await Promise.all(
            relationTargetTableIds.map(async (targetTableId) =>
              (await this.permissionService.canViewTable(user.id, targetTableId))
                ? targetTableId
                : null,
            ),
          )
        ).filter((value): value is string => value !== null);
    const page = await this.repository.listActiveRecords(
      tableId,
      query.limit,
      query.offset,
      query.search?.trim() || undefined,
      searchableRelationTargetTableIds,
    );
    return {
      items: await this.toResponses(page.items, fields, user),
      total: page.total,
      limit: query.limit,
      offset: query.offset,
    };
  }

  async summary(tableId: string, user: AuthUserDto): Promise<{ total: number; numericSums: Record<string, number>; optionCounts: Record<string, Record<string, number>> }> {
    await this.requireTable(tableId);
    await this.requireRead(user, tableId);
    const [fields, records] = await Promise.all([
      this.repository.listActiveFields(tableId),
      this.repository.listActiveRecordData(tableId),
    ]);
    const participantStatuses = await this.standardManagement.materializeContractParticipantStatuses(
      records.map((record) => ({ id: record.id, tableId })),
      fields,
    );
    const numericFields = fields.filter((field) => field.fieldType === "number" || field.fieldType === "currency");
    const optionFields = fields.filter((field) => field.fieldType === "single_select" || field.fieldType === "multi_select");
    const numericSums = Object.fromEntries(numericFields.map((field) => [field.id, 0])) as Record<string, number>;
    const optionCounts = Object.fromEntries(optionFields.map((field) => [field.id, {}])) as Record<string, Record<string, number>>;
    for (const record of records) {
      const data = record.data && typeof record.data === "object" && !Array.isArray(record.data)
        ? record.data as Record<string, JsonValue>
        : {};
      for (const field of numericFields) {
        const value = data[field.id];
        if (typeof value === "number" && Number.isFinite(value)) {
          numericSums[field.id] = (numericSums[field.id] ?? 0) + value;
        }
      }
      for (const field of optionFields) {
        const rawValue = field.name === "参编状态"
          ? participantStatuses.get(record.id) ?? data[field.id]
          : data[field.id];
        const values: JsonValue[] = field.fieldType === "multi_select"
          ? Array.isArray(rawValue) ? rawValue.filter((value): value is JsonValue => value !== undefined) : []
          : rawValue === undefined ? [] : [rawValue];
        for (const value of values) {
          if (typeof value !== "string") continue;
          optionCounts[field.id]![value] = (optionCounts[field.id]![value] ?? 0) + 1;
        }
      }
    }
    return { total: records.length, numericSums, optionCounts };
  }

  async get(recordId: string, user: AuthUserDto): Promise<RecordResponseDto> {
    const record = await this.requireRecord(recordId);
    await this.requireRead(user, record.tableId);
    const standard = await this.standardManagement.queryStandardRecord(record.tableId, record.id, user);
    if (standard) return standard as unknown as RecordResponseDto;
    const fields = await this.repository.listActiveFields(record.tableId);
    return this.toResponse(record, fields, user);
  }

  async create(
    tableId: string,
    input: CreateRecordDto,
    user: AuthUserDto,
    context: AdminActionContext,
  ): Promise<RecordResponseDto> {
    const initialTable = await this.requireTable(tableId);
    this.standardManagement.assertMutableTableName(initialTable.name);
    await this.requireEdit(user, tableId);

    return this.repository.transaction(async (transaction) => {
      const table = await this.requireTable(tableId, transaction);
      const fields = await this.repository.listActiveFields(tableId, transaction);
      const changes = await this.normalizeChanges(
        tableId,
        fields,
        input.data,
        undefined,
        transaction,
      );
      const relationChanges = await this.prepareRelationChanges(fields, changes, user, undefined, transaction);
      const data = this.standardManagement.applyContractCalculations(
        table.name,
        fields,
        this.applyChanges(this.emptyData(), changes),
      );
      this.validateRequiredRelationCreates(fields, relationChanges);
      this.validateRequired(fields, data);
      this.validateContractRequiredForCreate(table.name, fields, data);
      await this.enforceUnique(tableId, changes, undefined, transaction);
      await this.standardManagement.assertUnitIdentityUnique(
        table.name,
        tableId,
        fields,
        [{ data }],
        transaction,
      );

      const created = await this.repository.createRecord(
        tableId,
        this.toInputJson(data),
        context.actorUserId,
        transaction,
      );
      await this.relationsService.replace(created.id, relationChanges, transaction);
      const storedCreated = await this.requireRecord(created.id, transaction);
      await this.auditWriter.write(
        {
          action: "CREATE",
          actorUserId: context.actorUserId,
          afterData: await this.auditSnapshot(storedCreated, data, fields, transaction),
          ipAddress: context.ipAddress,
          metadata: {
            entityType: "record",
            eventType: "RECORD_CREATED",
            tableName: table.name,
            recordDisplay: this.recordDisplay(created.id, data, table.primaryFieldId, fields),
          },
          tableId,
          recordId: created.id,
        },
        transaction,
      );
      return this.toResponse(storedCreated, fields, user, transaction);
    });
  }

  update(
    recordId: string,
    input: UpdateRecordDto,
    user: AuthUserDto,
    context: AdminActionContext,
  ): Promise<RecordResponseDto> {
    return this.mutateRecord(
      recordId,
      input.version,
      input.data,
      user,
      context,
      "RECORD_UPDATED",
    );
  }

  updateCell(
    recordId: string,
    fieldId: string,
    input: UpdateCellDto,
    user: AuthUserDto,
    context: AdminActionContext,
  ): Promise<RecordResponseDto> {
    return this.mutateRecord(
      recordId,
      input.version,
      { [fieldId]: input.value },
      user,
      context,
      "RECORD_CELL_UPDATED",
      fieldId,
    );
  }

  async updateDerivedCell(
    derivedTableId: string,
    recordId: string,
    fieldId: string,
    input: UpdateCellDto,
    user: AuthUserDto,
    context: AdminActionContext,
  ): Promise<RecordResponseDto> {
    const mutation = await this.standardManagement.resolveDerivedCellMutation(derivedTableId, recordId, fieldId, user);
    await this.requireEdit(user, derivedTableId);
    await this.requireEdit(user, mutation.sourceTableId);
    if (input.version !== mutation.sourceVersion) {
      throw new ApiException(HttpStatus.CONFLICT, "RECORD_VERSION_CONFLICT", "记录已被其他用户修改，请刷新后重试");
    }
    return this.mutateRecord(
      mutation.sourceRecordId,
      input.version,
      { [mutation.sourceFieldId]: input.value },
      user,
      context,
      "RECORD_CELL_UPDATED",
      mutation.sourceFieldId,
    );
  }

  async remove(
    recordId: string,
    expectedVersion: number,
    user: AuthUserDto,
    context: AdminActionContext,
  ): Promise<{ success: true }> {
    const initial = await this.requireRecord(recordId);
    this.standardManagement.assertMutableTableName(initial.table.name);
    await this.requireManage(user, initial.tableId);

    await this.repository.transaction(async (transaction) => {
      const record = await this.requireRecord(recordId, transaction);
      this.assertVersion(record, expectedVersion);
      const fields = await this.repository.listActiveFields(record.tableId, transaction);
      const rawData = this.rawData(record.data);
      await this.standardManagement.assertRecordDeleteAllowed(record.id, record.table.name, transaction);
      const deletedAt = new Date();
      const result = await this.repository.conditionalSoftDelete(
        recordId,
        BigInt(expectedVersion),
        context.actorUserId,
        deletedAt,
        transaction,
      );
      if (result.count !== 1) {
        await this.throwMutationConflict(recordId, expectedVersion, transaction);
      }
      await this.auditWriter.write(
        {
          action: "DELETE",
          actorUserId: context.actorUserId,
          beforeData: await this.auditSnapshot(record, rawData, fields, transaction),
          afterData: { id: record.id, deleted: true, version: expectedVersion + 1 },
          ipAddress: context.ipAddress,
          metadata: {
            entityType: "record",
            eventType: "RECORD_DELETED",
            tableName: record.table.name,
            recordDisplay: this.recordDisplay(
              record.id,
              rawData,
              record.table.primaryFieldId,
              fields,
            ),
          },
          tableId: record.tableId,
          recordId,
        },
        transaction,
      );
    });
    return { success: true };
  }

  async batchDelete(
    tableId: string,
    input: BatchDeleteRecordsDto,
    user: AuthUserDto,
    context: AdminActionContext,
  ): Promise<BatchDeleteRecordsResponseDto> {
    const initialTable = await this.requireTable(tableId);
    this.standardManagement.assertMutableTableName(initialTable.name);
    await this.requireManage(user, tableId);
    const ids = input.records.map((item) => item.id);
    if (new Set(ids).size !== ids.length) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        "INVALID_BATCH_REQUEST",
        "批量删除不能包含重复 Record ID",
      );
    }

    await this.repository.transaction(async (transaction) => {
      const table = await this.requireTable(tableId, transaction);
      const records = await this.repository.findActiveRecordsByIds(ids, transaction);
      const byId = new Map(records.map((record) => [record.id, record]));
      for (const item of input.records) {
        const record = byId.get(item.id);
        if (!record || record.tableId !== tableId) {
          throw new ApiException(
            HttpStatus.BAD_REQUEST,
            "INVALID_BATCH_REQUEST",
            "批量删除包含不存在、已删除或属于其他数据表的 Record",
            { recordId: item.id },
          );
        }
        this.assertVersion(record, item.version);
        await this.standardManagement.assertRecordDeleteAllowed(record.id, table.name, transaction);
      }

      const fields = await this.repository.listActiveFields(tableId, transaction);
      const batchId = randomUUID();
      const sorted = [...input.records].sort((left, right) =>
        left.id.localeCompare(right.id),
      );
      for (const item of sorted) {
        const record = byId.get(item.id)!;
        const rawData = this.rawData(record.data);
        const result = await this.repository.conditionalSoftDelete(
          item.id,
          BigInt(item.version),
          context.actorUserId,
          new Date(),
          transaction,
        );
        if (result.count !== 1) {
          await this.throwMutationConflict(item.id, item.version, transaction);
        }
        await this.auditWriter.write(
          {
            action: "DELETE",
            actorUserId: context.actorUserId,
            beforeData: await this.auditSnapshot(record, rawData, fields, transaction),
            afterData: { id: record.id, deleted: true, version: item.version + 1 },
            ipAddress: context.ipAddress,
            metadata: {
              entityType: "record",
              eventType: "RECORD_DELETED",
              tableName: table.name,
              recordDisplay: this.recordDisplay(
                record.id,
                rawData,
                table.primaryFieldId,
                fields,
              ),
              batch: true,
              batchId,
            },
            tableId,
            recordId: record.id,
          },
          transaction,
        );
      }
    });
    return { success: true, deletedCount: input.records.length };
  }

  async batchWrite(
    tableId: string,
    input: BatchWriteRecordsDto,
    user: AuthUserDto,
    context: AdminActionContext,
    transaction?: Prisma.TransactionClient,
  ): Promise<BatchWriteRecordsResponseDto> {
    const initialTable = await this.requireTable(tableId, transaction);
    this.standardManagement.assertMutableTableName(initialTable.name);
    await this.requireEdit(user, tableId);
    const updates = input.updates ?? [];
    const creates = input.creates ?? [];
    this.validateBatchWriteRequest(updates, creates);

    const write = async (writeTransaction: Prisma.TransactionClient): Promise<BatchWriteRecordsResponseDto> => {
      const table = await this.requireTable(tableId, writeTransaction);
      const fields = await this.repository.listActiveFields(tableId, writeTransaction);
      const records = await this.repository.findActiveRecordsByIds(
        updates.map((item) => item.id),
        writeTransaction,
      );
      const byId = new Map(records.map((record) => [record.id, record]));
      const preparedUpdates: PreparedBatchUpdate[] = [];
      for (const item of [...updates].sort((left, right) => left.id.localeCompare(right.id))) {
        const record = byId.get(item.id);
        if (!record || record.tableId !== tableId) {
          throw new ApiException(
            HttpStatus.BAD_REQUEST,
            "INVALID_BATCH_WRITE_REQUEST",
            "批量写入包含不存在、已删除或属于其他数据表的 Record",
            { recordId: item.id },
          );
        }
        this.assertVersion(record, item.version);
        const before = this.rawData(record.data);
        const changes = await this.normalizeChanges(
          tableId,
          fields,
          item.data,
          before,
          writeTransaction,
        );
        const relationChanges = await this.prepareRelationChanges(fields, changes, user, record.id, writeTransaction);
        const after = this.standardManagement.applyContractCalculations(
          table.name,
          fields,
          this.applyChanges(before, changes),
        );
        await this.validateRequiredRelations(record.id, fields, relationChanges, writeTransaction);
        this.validateRequired(fields, after);
        this.validateContractRequiredForUpdate(table.name, fields, before, after);
        preparedUpdates.push({ input: item, record, before, after, changes, relationChanges });
      }

      const preparedCreates: PreparedBatchCreate[] = [];
      for (const item of creates) {
        const changes = await this.normalizeChanges(
          tableId,
          fields,
          item.data,
          undefined,
          writeTransaction,
        );
        const relationChanges = await this.prepareRelationChanges(fields, changes, user, undefined, writeTransaction);
        const data = this.standardManagement.applyContractCalculations(
          table.name,
          fields,
          this.applyChanges(this.emptyData(), changes),
        );
        this.validateRequiredRelationCreates(fields, relationChanges);
        this.validateRequired(fields, data);
        this.validateContractRequiredForCreate(table.name, fields, data);
        preparedCreates.push({ input: item, data, changes, relationChanges });
      }

      await this.enforceBatchUnique(
        tableId,
        preparedUpdates,
        preparedCreates,
        writeTransaction,
      );
      await this.standardManagement.assertUnitIdentityUnique(
        table.name,
        tableId,
        fields,
        [
          ...preparedUpdates.map((prepared) => ({ recordId: prepared.record.id, data: prepared.after })),
          ...preparedCreates.map((prepared) => ({ data: prepared.data })),
        ],
        writeTransaction,
      );

      const batchId = randomUUID();
      const updatedResponses: RecordResponseDto[] = [];
      for (const prepared of preparedUpdates) {
        const beforeSnapshot = await this.auditSnapshot(
          prepared.record,
          prepared.before,
          fields,
          writeTransaction,
        );
        const result = await this.repository.conditionalUpdate(
          prepared.record.id,
          BigInt(prepared.input.version),
          this.toInputJson(prepared.after),
          context.actorUserId,
          writeTransaction,
        );
        if (result.count !== 1) {
          await this.throwMutationConflict(
            prepared.record.id,
            prepared.input.version,
            writeTransaction,
          );
        }
        const updated = await this.requireRecord(prepared.record.id, writeTransaction);
        await this.relationsService.replace(updated.id, prepared.relationChanges, writeTransaction);
        const storedUpdated = await this.requireRecord(updated.id, writeTransaction);
        await this.auditWriter.write(
          {
            action: "UPDATE",
            actorUserId: context.actorUserId,
            beforeData: beforeSnapshot,
            afterData: await this.auditSnapshot(storedUpdated, prepared.after, fields, writeTransaction),
            ipAddress: context.ipAddress,
            metadata: {
              entityType: "record",
              eventType: "RECORD_UPDATED",
              tableName: table.name,
              recordDisplay: this.recordDisplay(
                updated.id,
                prepared.after,
                table.primaryFieldId,
                fields,
              ),
              batch: true,
              source: "grid_paste",
              batchId,
            },
            tableId,
            recordId: updated.id,
          },
          writeTransaction,
        );
        updatedResponses.push(await this.toResponse(storedUpdated, fields, user, writeTransaction));
      }

      const createdResponses: BatchWriteRecordsResponseDto["created"] = [];
      for (const prepared of preparedCreates) {
        const created = await this.repository.createRecord(
          tableId,
          this.toInputJson(prepared.data),
          context.actorUserId,
          writeTransaction,
        );
        await this.relationsService.replace(created.id, prepared.relationChanges, writeTransaction);
        const storedCreated = await this.requireRecord(created.id, writeTransaction);
        await this.auditWriter.write(
          {
            action: "CREATE",
            actorUserId: context.actorUserId,
            afterData: await this.auditSnapshot(storedCreated, prepared.data, fields, writeTransaction),
            ipAddress: context.ipAddress,
            metadata: {
              entityType: "record",
              eventType: "RECORD_CREATED",
              tableName: table.name,
              recordDisplay: this.recordDisplay(
                created.id,
                prepared.data,
                table.primaryFieldId,
                fields,
              ),
              batch: true,
              source: "grid_paste",
              batchId,
            },
            tableId,
            recordId: created.id,
          },
          writeTransaction,
        );
        createdResponses.push({
          clientId: prepared.input.clientId,
          record: await this.toResponse(storedCreated, fields, user, writeTransaction),
        });
      }

      return { updated: updatedResponses, created: createdResponses };
    };
    return transaction ? write(transaction) : this.repository.transaction(write);
  }

  private validateBatchWriteRequest(
    updates: BatchWriteUpdateDto[],
    creates: BatchWriteCreateDto[],
  ): void {
    const rowCount = updates.length + creates.length;
    if (rowCount === 0) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        "INVALID_BATCH_WRITE_REQUEST",
        "批量写入至少需要一条 update 或 create",
      );
    }
    if (rowCount > 500) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        "BATCH_WRITE_LIMIT_EXCEEDED",
        "批量写入不能超过 500 行",
        { maxRows: 500, actualRows: rowCount },
      );
    }
    const updateIds = updates.map((item) => item.id);
    if (new Set(updateIds).size !== updateIds.length) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        "INVALID_BATCH_WRITE_REQUEST",
        "批量写入不能重复更新同一个 Record",
      );
    }
    const clientIds = creates.map((item) => item.clientId);
    if (new Set(clientIds).size !== clientIds.length) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        "INVALID_BATCH_WRITE_REQUEST",
        "批量写入不能包含重复 clientId",
      );
    }
    const cells = [...updates, ...creates].reduce(
      (total, item) => total + Object.keys(item.data).length,
      0,
    );
    if (cells > 5_000) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        "BATCH_WRITE_LIMIT_EXCEEDED",
        "批量写入不能超过 5000 个单元格",
        { maxCells: 5_000, actualCells: cells },
      );
    }
  }

  private async enforceBatchUnique(
    tableId: string,
    updates: PreparedBatchUpdate[],
    creates: PreparedBatchCreate[],
    transaction: Prisma.TransactionClient,
  ): Promise<void> {
    const touched = [
      ...updates.flatMap((entry) =>
        entry.changes.map((change) => ({ change, recordId: entry.record.id })),
      ),
      ...creates.flatMap((entry) =>
        entry.changes.map((change) => ({ change, recordId: undefined })),
      ),
    ].filter((entry) => entry.change.field.uniqueValue);
    const fieldIds = [...new Set(touched.map((entry) => entry.change.field.id))].sort();
    await this.repository.acquireUniqueLocks(tableId, fieldIds, transaction);

    for (const fieldId of fieldIds) {
      const entries = touched.filter((entry) => entry.change.field.id === fieldId);
      const candidates = entries.filter(
        (entry): entry is typeof entry & {
          change: NormalizedChange & {
            result: { blank: false; value: Exclude<JsonValue, null> };
          };
        } => !entry.change.result.blank,
      );
      const seen = new Map<string, string | undefined>();
      for (const entry of candidates) {
        const key = JSON.stringify(entry.change.result.value);
        if (seen.has(key)) {
          throw new ApiException(
            HttpStatus.CONFLICT,
            "UNIQUE_FIELD_CONFLICT",
            "批量写入包含重复的唯一字段值",
            {
              fieldId,
              fieldName: entry.change.field.name,
              recordId: entry.recordId,
              conflictingRecordId: seen.get(key),
            },
          );
        }
        seen.set(key, entry.recordId);
      }
      const excludedRecordIds = entries.flatMap((entry) =>
        entry.recordId ? [entry.recordId] : [],
      );
      for (const entry of candidates) {
        const conflict = await this.repository.findUniqueConflict(
          tableId,
          fieldId,
          entry.change.result.value,
          excludedRecordIds,
          transaction,
        );
        if (conflict) {
          throw new ApiException(
            HttpStatus.CONFLICT,
            "UNIQUE_FIELD_CONFLICT",
            "字段值已被其他 Record 使用",
            {
              fieldId,
              fieldName: entry.change.field.name,
              conflictingRecordId: conflict.id,
            },
          );
        }
      }
    }
  }

  private async mutateRecord(
    recordId: string,
    expectedVersion: number,
    payload: Record<string, unknown>,
    user: AuthUserDto,
    context: AdminActionContext,
    eventType: "RECORD_UPDATED" | "RECORD_CELL_UPDATED",
    fieldId?: string,
  ): Promise<RecordResponseDto> {
    const initial = await this.requireRecord(recordId);
    this.standardManagement.assertMutableTableName(initial.table.name);
    await this.requireEdit(user, initial.tableId);

    return this.repository.transaction(async (transaction) => {
      const existing = await this.requireRecord(recordId, transaction);
      this.assertVersion(existing, expectedVersion);
      const fields = await this.repository.listActiveFields(existing.tableId, transaction);
      const rawBefore = this.rawData(existing.data);
      const beforeSnapshot = await this.auditSnapshot(
        existing,
        rawBefore,
        fields,
        transaction,
      );
      const changes = await this.normalizeChanges(
        existing.tableId,
        fields,
        payload,
        rawBefore,
        transaction,
      );
      const relationChanges = await this.prepareRelationChanges(fields, changes, user, existing.id, transaction);
      const rawAfter = this.standardManagement.applyContractCalculations(
        existing.table.name,
        fields,
        this.applyChanges(rawBefore, changes),
      );
      await this.validateRequiredRelations(existing.id, fields, relationChanges, transaction);
      this.validateRequired(fields, rawAfter);
      this.validateContractRequiredForUpdate(existing.table.name, fields, rawBefore, rawAfter);
      await this.enforceUnique(
        existing.tableId,
        changes,
        existing.id,
        transaction,
      );
      await this.standardManagement.assertUnitIdentityUnique(
        existing.table.name,
        existing.tableId,
        fields,
        [{ recordId: existing.id, data: rawAfter }],
        transaction,
      );
      const result = await this.repository.conditionalUpdate(
        existing.id,
        BigInt(expectedVersion),
        this.toInputJson(rawAfter),
        context.actorUserId,
        transaction,
      );
      if (result.count !== 1) {
        await this.throwMutationConflict(existing.id, expectedVersion, transaction);
      }
      await this.relationsService.replace(existing.id, relationChanges, transaction);
      const updated = await this.requireRecord(existing.id, transaction);
      await this.auditWriter.write(
        {
          action: "UPDATE",
          actorUserId: context.actorUserId,
          beforeData: beforeSnapshot,
          afterData: await this.auditSnapshot(updated, rawAfter, fields, transaction),
          ipAddress: context.ipAddress,
          metadata: {
            entityType: "record",
            eventType,
            tableName: existing.table.name,
            recordDisplay: this.recordDisplay(
              existing.id,
              rawAfter,
              existing.table.primaryFieldId,
              fields,
            ),
            ...(fieldId ? { fieldId } : {}),
          },
          tableId: existing.tableId,
          recordId: existing.id,
        },
        transaction,
      );
      return this.toResponse(updated, fields, user, transaction);
    });
  }

  private async normalizeChanges(
    tableId: string,
    fields: RecordField[],
    payload: Record<string, unknown>,
    existingData: RawRecordData | undefined,
    transaction: Prisma.TransactionClient,
  ): Promise<NormalizedChange[]> {
    const activeById = new Map(fields.map((field) => [field.id, field]));
    const fieldIds = Object.keys(payload);
    const malformedId = fieldIds.find((fieldId) => !UUID_PATTERN.test(fieldId));
    if (malformedId) {
      throw new ApiException(
        HttpStatus.NOT_FOUND,
        "FIELD_NOT_FOUND",
        "字段不存在或已删除",
        { fieldId: malformedId },
      );
    }
    const missingIds = fieldIds.filter((fieldId) => !activeById.has(fieldId));
    if (missingIds.length > 0) {
      const known = await this.repository.findFieldsByIds(missingIds, transaction);
      const knownById = new Map(known.map((field) => [field.id, field]));
      const otherTableId = missingIds.find(
        (fieldId) => knownById.get(fieldId)?.tableId !== undefined && knownById.get(fieldId)?.tableId !== tableId,
      );
      if (otherTableId) {
        throw new ApiException(
          HttpStatus.BAD_REQUEST,
          "FIELD_NOT_IN_TABLE",
          "字段不属于该 Record 的数据表",
          { fieldId: otherTableId, tableId },
        );
      }
      throw new ApiException(
        HttpStatus.NOT_FOUND,
        "FIELD_NOT_FOUND",
        "字段不存在或已删除",
        { fieldId: missingIds[0] },
      );
    }

    return fieldIds.map((fieldId) => {
      const field = activeById.get(fieldId)!;
      const existingOptionIds = this.optionIds(existingData?.[fieldId]);
      return {
        field,
        result: this.validator.normalize(field, payload[fieldId], {
          allowExistingDeletedOptionIds: existingOptionIds,
        }),
      };
    });
  }

  private applyChanges(
    existing: RawRecordData,
    changes: NormalizedChange[],
  ): RawRecordData {
    const result = this.emptyData();
    for (const [key, value] of Object.entries(existing)) result[key] = value;
    for (const change of changes) {
      if (change.field.fieldType === "relation") continue;
      if (change.result.blank) {
        delete result[change.field.id];
      } else {
        result[change.field.id] = change.result.value;
      }
    }
    return result;
  }

  private validateRequired(fields: RecordField[], data: RawRecordData): void {
    for (const field of fields) {
      if (
        field.fieldType !== "relation" &&
        field.required &&
        (!Object.prototype.hasOwnProperty.call(data, field.id) ||
          this.validator.isBlank(field.fieldType, data[field.id]))
      ) {
        throw new ApiException(
          HttpStatus.BAD_REQUEST,
          "REQUIRED_FIELD_MISSING",
          "必填字段不能为空",
          { fieldId: field.id, fieldName: field.name },
        );
      }
    }
  }

  private validateContractRequiredForCreate(
    tableName: string,
    fields: RecordField[],
    data: RawRecordData,
  ): void {
    for (const field of fields) {
      if (!isContractRequiredField(tableName, field.name)) continue;
      if (
        !Object.prototype.hasOwnProperty.call(data, field.id) ||
        isContractRequiredValueBlank(field.fieldType, data[field.id])
      ) {
        throw new ApiException(
          HttpStatus.BAD_REQUEST,
          "REQUIRED_FIELD_MISSING",
          contractRequiredMessage(field.name),
          { fieldId: field.id, fieldName: field.name },
        );
      }
    }
  }

  private validateContractRequiredForUpdate(
    tableName: string,
    fields: RecordField[],
    before: RawRecordData,
    after: RawRecordData,
  ): void {
    for (const field of fields) {
      if (!isContractRequiredField(tableName, field.name)) continue;
      const beforeBlank = isContractRequiredValueBlank(field.fieldType, before[field.id]);
      const afterBlank = isContractRequiredValueBlank(field.fieldType, after[field.id]);
      if (afterBlank && !beforeBlank) {
        throw new ApiException(
          HttpStatus.BAD_REQUEST,
          "REQUIRED_FIELD_MISSING",
          contractRequiredMessage(field.name),
          { fieldId: field.id, fieldName: field.name },
        );
      }
    }
  }

  private validateRequiredRelationCreates(fields: RecordField[], changes: PreparedRelationChange[]): void {
    const byId = new Map(changes.map((change) => [change.field.id, change.targetIds]));
    for (const field of fields.filter((candidate) => candidate.fieldType === "relation" && candidate.required)) {
      if ((byId.get(field.id)?.length ?? 0) === 0) {
        throw new ApiException(HttpStatus.BAD_REQUEST, "REQUIRED_FIELD_MISSING", "必填字段不能为空", { fieldId: field.id, fieldName: field.name });
      }
    }
  }

  private async validateRequiredRelations(
    recordId: string,
    fields: RecordField[],
    changes: PreparedRelationChange[],
    transaction: Prisma.TransactionClient,
  ): Promise<void> {
    const changed = new Map(changes.map((change) => [change.field.id, change.targetIds]));
    for (const field of fields.filter((candidate) => candidate.fieldType === "relation" && candidate.required)) {
      const targetIds = changed.get(field.id);
      if (targetIds !== undefined) {
        if (targetIds.length === 0) throw new ApiException(HttpStatus.BAD_REQUEST, "REQUIRED_FIELD_MISSING", "必填字段不能为空", { fieldId: field.id, fieldName: field.name });
        continue;
      }
      const edges = await this.relationsService.getActiveEdges(recordId, field.id, transaction);
      if (edges.length === 0) throw new ApiException(HttpStatus.BAD_REQUEST, "REQUIRED_FIELD_MISSING", "必填字段不能为空", { fieldId: field.id, fieldName: field.name });
    }
  }

  private async enforceUnique(
    tableId: string,
    changes: NormalizedChange[],
    excludeRecordId: string | undefined,
    transaction: Prisma.TransactionClient,
  ): Promise<void> {
    const uniqueChanges = changes
      .filter(
        (change): change is NormalizedChange & { result: { blank: false; value: Exclude<JsonValue, null> } } =>
          change.field.uniqueValue && !change.result.blank,
      );
    uniqueChanges.sort((left, right) =>
      left.field.id.localeCompare(right.field.id),
    );
    await this.repository.acquireUniqueLocks(
      tableId,
      uniqueChanges.map((change) => change.field.id),
      transaction,
    );
    for (const change of uniqueChanges) {
      const conflict = await this.repository.findUniqueConflict(
        tableId,
        change.field.id,
        change.result.value,
        excludeRecordId ? [excludeRecordId] : [],
        transaction,
      );
      if (conflict) {
        throw new ApiException(
          HttpStatus.CONFLICT,
          "UNIQUE_FIELD_CONFLICT",
          "字段值已被其他 Record 使用",
          {
            fieldId: change.field.id,
            fieldName: change.field.name,
            conflictingRecordId: conflict.id,
          },
        );
      }
    }
  }

  private async requireTable(
    tableId: string,
    transaction?: Prisma.TransactionClient,
  ) {
    if (!UUID_PATTERN.test(tableId)) {
      throw new ApiException(
        HttpStatus.NOT_FOUND,
        "TABLE_NOT_FOUND",
        "数据表不存在或已删除",
      );
    }
    const table = await this.repository.findActiveTable(tableId, transaction);
    if (!table) {
      throw new ApiException(
        HttpStatus.NOT_FOUND,
        "TABLE_NOT_FOUND",
        "数据表不存在或已删除",
      );
    }
    return table;
  }

  private async requireRecord(
    recordId: string,
    transaction?: Prisma.TransactionClient,
  ): Promise<StoredRecord> {
    if (!UUID_PATTERN.test(recordId)) {
      throw new ApiException(
        HttpStatus.NOT_FOUND,
        "RECORD_NOT_FOUND",
        "Record 不存在或已删除",
      );
    }
    const record = await this.repository.findActiveRecord(recordId, transaction);
    if (!record) {
      throw new ApiException(
        HttpStatus.NOT_FOUND,
        "RECORD_NOT_FOUND",
        "Record 不存在或已删除",
      );
    }
    if (record.table.deletedAt !== null) {
      throw new ApiException(
        HttpStatus.NOT_FOUND,
        "TABLE_NOT_FOUND",
        "数据表不存在或已删除",
      );
    }
    return record;
  }

  private assertVersion(record: StoredRecord, expectedVersion: number): void {
    const actualVersion = this.versionNumber(record.version);
    if (actualVersion !== expectedVersion) {
      throw this.versionConflict(record.id, expectedVersion, actualVersion);
    }
  }

  private async throwMutationConflict(
    recordId: string,
    expectedVersion: number,
    transaction: Prisma.TransactionClient,
  ): Promise<never> {
    const current = await this.repository.findRecordVersion(recordId, transaction);
    if (!current || current.deletedAt !== null) {
      throw new ApiException(
        HttpStatus.NOT_FOUND,
        "RECORD_NOT_FOUND",
        "Record 不存在或已删除",
      );
    }
    throw this.versionConflict(
      recordId,
      expectedVersion,
      this.versionNumber(current.version),
    );
  }

  private versionConflict(
    recordId: string,
    expectedVersion: number,
    actualVersion: number,
  ): ApiException {
    return new ApiException(
      HttpStatus.CONFLICT,
      "RECORD_VERSION_CONFLICT",
      "Record 已被其他请求修改，请刷新后重试",
      { recordId, expectedVersion, actualVersion },
    );
  }

  private async requireRead(user: AuthUserDto, tableId: string): Promise<void> {
    if (!user.isAdmin) await this.permissionService.requireView(user.id, tableId);
  }

  private async requireEdit(user: AuthUserDto, tableId: string): Promise<void> {
    if (!user.isAdmin) await this.permissionService.requireEdit(user.id, tableId);
  }

  private async requireManage(user: AuthUserDto, tableId: string): Promise<void> {
    if (!user.isAdmin) await this.permissionService.requireManage(user.id, tableId);
  }

  private async toResponse(record: StoredRecord, fields: RecordField[], user: AuthUserDto, transaction?: Prisma.TransactionClient): Promise<RecordResponseDto> {
    const responses = await this.toResponses([record], fields, user, transaction);
    return responses[0]!;
  }

  async toResponses(records: StoredRecord[], fields: RecordField[], user: AuthUserDto, transaction?: Prisma.TransactionClient): Promise<RecordResponseDto[]> {
    const relationMap = await this.relationsService.materialize(records.map((record) => record.id), fields, user, transaction);
    const formulaMap = this.formulas.materialize(records, fields);
    const computedMap = await this.computedFields.materialize(records, fields, user, transaction);
    const [attachmentMap, participantStatusMap] = await Promise.all([
      this.attachments.materialize(records.map((record) => record.id), fields, transaction),
      transaction ? Promise.resolve(new Map<string, string>()) : this.standardManagement.materializeContractParticipantStatuses(records, fields),
    ]);
    return records.map((record) => {
    const raw = this.rawData(record.data);
    const data = this.emptyData();
    for (const field of fields) {
      if (
        !["formula", "lookup", "rollup"].includes(field.fieldType) &&
        Object.prototype.hasOwnProperty.call(raw, field.id) &&
        raw[field.id] !== null
      ) {
        data[field.id] = raw[field.id]!;
      }
    }
    const relation = relationMap.get(record.id);
    const formula = formulaMap.get(record.id);
    const computed = computedMap.get(record.id);
    const attachment = attachmentMap.get(record.id);
    const participantStatusField = fields.find((field) => field.name === "参编状态");
    const participantStatus = participantStatusMap.get(record.id);
    if (participantStatusField && participantStatus) data[participantStatusField.id] = participantStatus;
    return {
      id: record.id,
      tableId: record.tableId,
      data: { ...data, ...(attachment?.data ?? {}), ...(relation?.data ?? {}), ...(formula?.values ?? {}), ...(computed?.values ?? {}) },
      version: this.versionNumber(record.version),
      createdBy: record.createdById,
      updatedBy: record.updatedById,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      relationDisplay: relation?.relationDisplay,
      formulaErrors: formula && Object.keys(formula.errors).length > 0 ? formula.errors : undefined,
      computedAccess: computed && Object.keys(computed.access).length > 0 ? computed.access : undefined,
      computedErrors: computed && Object.keys(computed.errors).length > 0 ? computed.errors : undefined,
    };
    });
  }

  private async prepareRelationChanges(
    fields: RecordField[],
    changes: NormalizedChange[],
    user: AuthUserDto,
    sourceRecordId: string | undefined,
    transaction: Prisma.TransactionClient,
  ): Promise<PreparedRelationChange[]> {
    return Promise.all(
      changes
        .filter((change) => change.field.fieldType === "relation")
        .map((change) => this.relationsService.prepare(
          change.field,
          change.result.blank ? null : change.result.value,
          user,
          sourceRecordId,
          transaction,
        )),
    );
  }

  private async auditSnapshot(
    record: StoredRecord,
    data: RawRecordData,
    fields: RecordField[],
    transaction: Prisma.TransactionClient,
  ) {
    const relationData = await this.relationsService.relationData([record.id], fields, transaction);
    const semanticData = { ...data, ...(relationData.get(record.id) ?? {}) };
    return {
      id: record.id,
      tableId: record.tableId,
      data: semanticData,
      version: this.versionNumber(record.version),
      createdBy: record.createdById,
      updatedBy: record.updatedById,
    };
  }

  private recordDisplay(
    recordId: string,
    data: RawRecordData,
    primaryFieldId: string | null,
    fields: RecordField[],
  ): string {
    if (!primaryFieldId || !Object.prototype.hasOwnProperty.call(data, primaryFieldId)) {
      return recordId.slice(0, 8);
    }
    const value = data[primaryFieldId];
    if (value === null || value === undefined) return recordId.slice(0, 8);
    const field = fields.find((candidate) => candidate.id === primaryFieldId);
    if (field?.fieldType === "single_select" && typeof value === "string") {
      return field.options.find((option) => option.id === value)?.label ?? value;
    }
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      return String(value);
    }
    return JSON.stringify(value);
  }

  private rawData(input: Prisma.JsonValue): RawRecordData {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      throw new ApiException(
        HttpStatus.INTERNAL_SERVER_ERROR,
        "INVALID_RECORD_DATA",
        "Record data 数据不合法",
      );
    }
    const data = this.emptyData();
    for (const [key, value] of Object.entries(input)) {
      data[key] = value as JsonValue;
    }
    return data;
  }

  private emptyData(): RawRecordData {
    return Object.create(null) as RawRecordData;
  }

  private toInputJson(data: RawRecordData): Prisma.InputJsonObject {
    return data as Prisma.InputJsonObject;
  }

  private optionIds(value: JsonValue | undefined): ReadonlySet<string> {
    if (typeof value === "string") return new Set([value]);
    if (Array.isArray(value)) {
      return new Set(value.filter((item): item is string => typeof item === "string"));
    }
    return new Set();
  }

  private versionNumber(version: bigint): number {
    const value = Number(version);
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new ApiException(
        HttpStatus.INTERNAL_SERVER_ERROR,
        "INVALID_RECORD_VERSION",
        "Record version 超出 API 安全整数范围",
      );
    }
    return value;
  }
}
