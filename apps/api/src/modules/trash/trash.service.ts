import { HttpStatus, Injectable } from "@nestjs/common";

import { isFieldType, type JsonValue, type TrashItemDto, type TrashResourceType } from "@internal-multitable/shared";
import { ApiException } from "../../common/api.exception";
import type { Prisma } from "../../generated/prisma/client";
import { AuditWriter } from "../audit/audit-writer.service";
import { AttachmentStorageService } from "../attachments/attachment-storage.service";
import { ComputedFieldConfigValidator } from "../fields/computed-field-config.validator";
import { FieldDependencyService } from "../fields/field-dependency.service";
import { FieldConfigValidator } from "../fields/field-config.validator";
import { FormulaMetadataService } from "../formulas/formula-metadata.service";
import { FieldValueValidator } from "../record-validation/field-value.validator";
import { RecordsRepository } from "../records/records.repository";
import { ViewConfigValidator } from "../views/view-config.validator";
import { TrashRepository } from "./trash.repository";
import type { TrashQueryDto } from "./dto/trash-query.dto";
import type { TrashRestoreDto } from "./dto/trash-action.dto";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

type Context = { actorUserId: string; ipAddress: string | null };
type AnyRecord = Record<string, unknown>;

@Injectable()
export class TrashService {
  constructor(
    private readonly repository: TrashRepository,
    private readonly auditWriter: AuditWriter,
    private readonly values: FieldValueValidator,
    private readonly config: FieldConfigValidator,
    private readonly storage: AttachmentStorageService,
    private readonly records: RecordsRepository,
    private readonly formulaMetadata: FormulaMetadataService,
    private readonly computedConfig: ComputedFieldConfigValidator,
    private readonly fieldDependencies: FieldDependencyService,
    private readonly viewConfig: ViewConfigValidator,
  ) {}

  async list(input: TrashQueryDto) {
    const deletedFrom = this.parseDate(input.deletedFrom, "deletedFrom");
    const deletedTo = this.parseDate(input.deletedTo, "deletedTo");
    if (deletedFrom && deletedTo && deletedFrom > deletedTo) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_TRASH_QUERY", "回收站删除时间范围不合法");
    }
    const query = {
      tableId: input.tableId,
      search: input.search,
      deletedFrom,
      deletedTo,
      page: input.page,
      pageSize: input.pageSize,
    };
    if (!input.resourceType) {
      const result = await this.repository.listAll(query);
      return { items: result.rows.map(({ resourceType, row }) => this.toItem(resourceType, row)), total: result.total, page: input.page, pageSize: input.pageSize, typeCounts: result.typeCounts };
    }
    const result = await this.repository.list(input.resourceType, query);
    return { items: result.rows.map((row) => this.toItem(input.resourceType!, row)), total: result.total, page: input.page, pageSize: input.pageSize };
  }

  async restore(resourceType: TrashResourceType, id: string, input: TrashRestoreDto, context: Context) {
    this.assertUuid(id);
    switch (resourceType) {
      case "record": return this.restoreRecord(id, context);
      case "table": return this.restoreTable(id, context);
      case "field": return this.restoreField(id, context);
      case "view": return this.restoreView(id, context);
      case "attachment": return this.restoreAttachment(id, input.expectedRecordVersion, context);
    }
  }

  async purge(resourceType: TrashResourceType, id: string, confirmation: string | undefined, context: Context): Promise<{ success: true }> {
    if (confirmation !== "PERMANENT_DELETE") throw new ApiException(HttpStatus.BAD_REQUEST, "PURGE_CONFIRMATION_REQUIRED", "永久删除需要明确确认");
    this.assertUuid(id);
    switch (resourceType) {
      case "record": await this.purgeRecord(id, context); break;
      case "table": await this.purgeTable(id, context); break;
      case "field": await this.purgeField(id, context); break;
      case "view": await this.purgeView(id, context); break;
      case "attachment": await this.purgeAttachment(id, context); break;
    }
    return { success: true };
  }

  private async restoreRecord(id: string, context: Context) {
    return this.repository.transaction(async (tx) => {
      await this.repository.lockResource("record", id, tx);
      const record = await this.repository.findDeletedRecord(id, tx);
      if (!record) throw this.notFound();
      if (!record.deletedAt) throw this.notDeleted();
      if (record.table.deletedAt) throw this.restoreConflict("所属数据表已删除", { tableId: record.tableId });
      const fields = await tx.dataField.findMany({ where: { tableId: record.tableId, deletedAt: null }, include: { options: true }, orderBy: [{ position: "asc" }, { id: "asc" }] });
      const data = this.object(record.data);
      for (const field of fields) {
        if (field.fieldType === "relation") {
          if (field.required && await tx.recordRelation.count({ where: { sourceRecordId: id, sourceFieldId: field.id, deletedAt: null } }) === 0) throw this.restoreConflict("Record 不满足当前必填关联字段", { fieldId: field.id, fieldName: field.name });
          continue;
        }
        if (field.fieldType === "attachment" || field.fieldType === "formula" || field.fieldType === "lookup" || field.fieldType === "rollup") continue;
        const value = data[field.id];
        try {
          this.values.normalize(
            { ...field, config: field.config, options: field.options },
            value,
            {
              enforceReadonly: false,
              enforceRequired: true,
              allowExistingDeletedOptionIds: new Set(field.options.filter((option) => option.deletedAt).map((option) => option.id)),
            },
          );
        } catch (error: unknown) {
          throw this.restoreConflict("Record 与当前字段配置不兼容", { fieldId: field.id, fieldName: field.name, cause: this.errorCode(error, "FIELD_VALIDATION_ERROR") });
        }
      }
      await this.checkUnique(record.tableId, fields, data, id, tx);
      await tx.record.update({ where: { id }, data: { deletedAt: null, version: { increment: 1 }, updatedById: context.actorUserId } });
      const displayName = this.recordName(record);
      await this.auditWriter.write({ action: "RESTORE", actorUserId: context.actorUserId, beforeData: { id, data: record.data, deleted: true, version: String(record.version) }, afterData: { id, data: record.data, deleted: false, version: String(record.version + BigInt(1)) }, metadata: { entityType: "record", eventType: "RESOURCE_RESTORED", resourceType: "record", resourceId: id, displayName, recordDisplay: displayName, tableName: record.table.name, tableId: record.tableId }, ipAddress: context.ipAddress, tableId: record.tableId, recordId: id }, tx);
      return { id, resourceType: "record", version: Number(record.version + BigInt(1)) };
    });
  }

  private async restoreTable(id: string, context: Context) {
    return this.repository.transaction(async (tx) => {
      await this.repository.lockResource("table", id, tx);
      const table = await this.repository.findDeletedTable(id, tx);
      if (!table) throw this.notFound();
      if (!table.deletedAt) throw this.notDeleted();
      if (await this.repository.activeTableNameConflict(table.name, id, tx)) throw this.restoreConflict("数据表名称已被占用", { name: table.name });
      // Validators resolve only active tables, so make the row visible inside this transaction.
      await tx.dataTable.update({ where: { id }, data: { deletedAt: null } });
      for (const field of table.fields.filter((candidate) => candidate.deletedAt === null)) {
        await this.validateFieldDependencies(field, tx);
      }
      await this.auditWriter.write({ action: "RESTORE", actorUserId: context.actorUserId, beforeData: { id, name: table.name, deleted: true }, afterData: { id, name: table.name, deleted: false }, metadata: { entityType: "data_table", eventType: "RESOURCE_RESTORED", resourceType: "table", resourceId: id, displayName: table.name, tableName: table.name }, ipAddress: context.ipAddress, tableId: id }, tx);
      return { id, resourceType: "table" };
    });
  }

  private async restoreField(id: string, context: Context) {
    return this.repository.transaction(async (tx) => {
      await this.repository.lockResource("field", id, tx);
      const field = await this.repository.findDeletedField(id, tx);
      if (!field) throw this.notFound();
      if (!field.deletedAt) throw this.notDeleted();
      if (field.table.deletedAt) throw this.restoreConflict("所属数据表已删除", { tableId: field.tableId });
      if (await this.repository.activeFieldNameConflict(field.tableId, field.name, id, tx)) throw this.restoreConflict("字段名称已被占用", { name: field.name });
      await tx.dataField.update({ where: { id }, data: { deletedAt: null } });
      await this.validateFieldDependencies(field, tx);
      const records = await tx.record.findMany({ where: { tableId: field.tableId, deletedAt: null }, select: { id: true, data: true } });
      for (const record of records) {
        const value = this.object(record.data)[id];
        if (field.fieldType === "relation") {
          if (field.required && await tx.recordRelation.count({ where: { sourceRecordId: record.id, sourceFieldId: id, deletedAt: null } }) === 0) {
            throw new ApiException(HttpStatus.CONFLICT, "FIELD_CONSTRAINT_CONFLICT", "历史 Record 不满足必填关联字段", { fieldId: id, recordId: record.id });
          }
          continue;
        }
        if (field.fieldType === "attachment" || field.fieldType === "formula" || field.fieldType === "lookup" || field.fieldType === "rollup") continue;
        try {
          this.values.normalize({ ...field, options: field.options }, value, {
            enforceReadonly: false,
            enforceRequired: true,
            allowExistingDeletedOptionIds: new Set(field.options.map((option) => option.id)),
          });
        } catch {
          throw new ApiException(HttpStatus.CONFLICT, "FIELD_CONSTRAINT_CONFLICT", "历史 Record 值与字段配置不兼容", { fieldId: id, recordId: record.id });
        }
      }
      if (field.uniqueValue) await this.checkUnique(field.tableId, [field], {}, undefined, tx, records);
      await this.auditWriter.write({ action: "RESTORE", actorUserId: context.actorUserId, beforeData: { id, name: field.name, deleted: true }, afterData: { id, name: field.name, deleted: false }, metadata: { entityType: "data_field", eventType: "RESOURCE_RESTORED", resourceType: "field", resourceId: id, displayName: field.name, tableName: field.table.name, tableId: field.tableId }, ipAddress: context.ipAddress, tableId: field.tableId }, tx);
      return { id, resourceType: "field", tableId: field.tableId };
    });
  }

  private async restoreView(id: string, context: Context) {
    return this.repository.transaction(async (tx) => {
      await this.repository.lockResource("view", id, tx);
      const view = await this.repository.findDeletedView(id, tx);
      if (!view) throw this.notFound();
      if (!view.deletedAt) throw this.notDeleted();
      if (view.table.deletedAt) throw this.restoreConflict("所属数据表已删除", { tableId: view.tableId });
      if (await this.repository.activeViewNameConflict(view.tableId, view.name, id, tx)) throw this.restoreConflict("视图名称已被占用", { name: view.name });
      const fieldIds = [...view.filters, ...view.sorts, ...view.groups].map((entry) => entry.fieldId);
      if (fieldIds.length > 0) {
        const active = await tx.dataField.count({ where: { id: { in: [...new Set(fieldIds)] }, tableId: view.tableId, deletedAt: null } });
        if (active !== new Set(fieldIds).size) throw new ApiException(HttpStatus.CONFLICT, "TRASH_RESTORE_DEPENDENCY_CONFLICT", "视图引用的字段不可用", { fieldIds: [...new Set(fieldIds)] });
      }
      const fields = await tx.dataField.findMany({ where: { tableId: view.tableId, deletedAt: null }, select: { id: true, position: true } });
      try {
        this.viewConfig.normalize(view.config, fields);
      } catch (error: unknown) {
        throw new ApiException(HttpStatus.CONFLICT, "TRASH_RESTORE_DEPENDENCY_CONFLICT", "视图布局配置与当前字段不兼容", { cause: this.errorCode(error, "INVALID_VIEW_CONFIG") });
      }
      await tx.view.update({ where: { id }, data: { deletedAt: null } });
      await this.auditWriter.write({ action: "RESTORE", actorUserId: context.actorUserId, beforeData: { id, name: view.name, config: view.config, filters: view.filters, sorts: view.sorts, groups: view.groups, deleted: true }, afterData: { id, name: view.name, config: view.config, filters: view.filters, sorts: view.sorts, groups: view.groups, deleted: false }, metadata: { entityType: "view", eventType: "RESOURCE_RESTORED", resourceType: "view", resourceId: id, displayName: view.name, tableName: view.table.name, tableId: view.tableId }, ipAddress: context.ipAddress, tableId: view.tableId }, tx);
      return { id, resourceType: "view", tableId: view.tableId };
    });
  }

  private async restoreAttachment(id: string, expectedVersion: string | undefined, context: Context) {
    const expected = expectedVersion === undefined ? undefined : Number(expectedVersion);
    if (expectedVersion !== undefined && (!Number.isSafeInteger(expected) || expected! < 1)) throw this.restoreConflict("expectedRecordVersion 不合法");
    return this.repository.transaction(async (tx) => {
      const initial = await this.repository.findAttachment(id, tx);
      if (!initial) throw this.notFound();
      const initialLink = initial.recordAttachments.find((link) => link.deletedAt !== null);
      if (!initialLink) {
        if (!initial.deletedAt) throw this.notDeleted();
        throw this.restoreConflict("附件没有可恢复的删除链接");
      }
      await this.repository.lockRecord(initialLink.recordId, tx);
      await this.repository.lockResource("attachment", id, tx);
      const attachment = await this.repository.findAttachment(id, tx);
      if (!attachment) throw this.notFound();
      const deletedLink = attachment.recordAttachments.find((link) => link.id === initialLink.id && link.deletedAt !== null);
      if (!attachment.deletedAt && !deletedLink) throw this.notDeleted();
      if (!deletedLink) throw this.restoreConflict("附件没有可恢复的删除链接");
      const record = deletedLink.record;
      const field = deletedLink.field;
      if (record.deletedAt || record.table.deletedAt || field.deletedAt || field.fieldType !== "attachment") throw this.restoreConflict("附件所属 Record、字段或数据表不可用");
      if (field.readonly) throw this.restoreConflict("只读附件字段不能恢复已移除附件", { fieldId: field.id });
      const actual = Number(record.version);
      if (expected === undefined || actual !== expected) throw new ApiException(HttpStatus.CONFLICT, "RECORD_VERSION_CONFLICT", "Record 已被其他请求修改，请刷新后重试", { recordId: record.id, expectedVersion: expected, actualVersion: actual });
      if (!(await this.storage.isAvailable(attachment.storagePath))) throw new ApiException(HttpStatus.CONFLICT, "ATTACHMENT_FILE_MISSING", "附件文件不可用");
      const config = this.object(field.config);
      const maxFiles = typeof config.maxFiles === "number" ? config.maxFiles : 10;
      const activeLinks = await tx.recordAttachment.findMany({ where: { recordId: record.id, fieldId: field.id, deletedAt: null }, orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }] });
      const activeCount = activeLinks.length;
      if (activeCount >= maxFiles) throw new ApiException(HttpStatus.CONFLICT, "ATTACHMENT_LIMIT_EXCEEDED", "附件数量超过字段限制", { maxFiles });
      await tx.attachment.update({ where: { id }, data: { deletedAt: null } });
      await tx.recordAttachment.update({ where: { id: deletedLink.id }, data: { deletedAt: null } });
      const orderedLinks = [...activeLinks, deletedLink]
        .sort((left, right) => left.position - right.position || left.createdAt.getTime() - right.createdAt.getTime() || left.id.localeCompare(right.id));
      for (const [position, link] of orderedLinks.entries()) {
        if (link.position !== position || link.id === deletedLink.id) await tx.recordAttachment.update({ where: { id: link.id }, data: { position } });
      }
      const changed = await tx.record.updateMany({ where: { id: record.id, version: record.version, deletedAt: null }, data: { version: { increment: 1 }, updatedById: context.actorUserId } });
      if (changed.count !== 1) throw new ApiException(HttpStatus.CONFLICT, "RECORD_VERSION_CONFLICT", "Record 已被其他请求修改，请刷新后重试", { recordId: record.id, expectedVersion: expected });
      const restoredPosition = orderedLinks.findIndex((link) => link.id === deletedLink.id);
      const safeAttachment = { id, filename: attachment.originalName, size: attachment.fileSize.toString(), position: restoredPosition };
      await this.auditWriter.write({ action: "RESTORE", actorUserId: context.actorUserId, beforeData: { attachment: safeAttachment, deleted: true, version: String(record.version) }, afterData: { attachment: safeAttachment, deleted: false, version: String(record.version + BigInt(1)) }, metadata: { entityType: "record_attachment", eventType: "ATTACHMENT_RESTORED", resourceType: "attachment", resourceId: id, displayName: attachment.originalName, filename: attachment.originalName, fieldId: field.id, tableName: record.table.name }, ipAddress: context.ipAddress, tableId: record.tableId, recordId: record.id }, tx);
      return { id, resourceType: "attachment", recordId: record.id, version: actual + 1 };
    });
  }

  private async purgeRecord(id: string, context: Context): Promise<void> {
    const record = await this.repository.findDeletedRecord(id);
    if (!record) throw this.notFound();
    if (!record.deletedAt) throw this.notDeleted();
    const attachmentIds = [...new Set(record.attachments.map((link) => link.attachmentId))];
    const orphanAttachments = (await Promise.all(attachmentIds.map(async (attachmentId) =>
      (await this.repository.client.recordAttachment.count({ where: { attachmentId, recordId: { not: id } } })) === 0 ? attachmentId : null,
    ))).filter((attachmentId): attachmentId is string => attachmentId !== null);
    const staged = await this.stageAttachments(orphanAttachments);
    try {
      await this.repository.transaction(async (tx) => {
        await this.repository.lockResource("record", id, tx);
        const current = await this.repository.findDeletedRecord(id, tx);
        if (!current) throw this.notFound();
        if (!current.deletedAt) throw this.notDeleted();
        const inbound = await this.repository.inboundActiveRelations(id, tx);
        if (inbound.length > 0) throw new ApiException(HttpStatus.CONFLICT, "TRASH_RESOURCE_IN_USE", "Record 仍被关联字段引用", { relationFieldIds: [...new Set(inbound.map((item) => item.sourceFieldId))], sourceTableIds: [...new Set(inbound.map((item) => item.sourceRecord.tableId))], count: inbound.length });
        for (const attachmentId of orphanAttachments) {
          const otherLinks = await tx.recordAttachment.count({ where: { attachmentId, recordId: { not: id } } });
          if (otherLinks > 0) throw new ApiException(HttpStatus.CONFLICT, "TRASH_RESOURCE_IN_USE", "附件出现其他可恢复链接，Record purge 已取消", { attachmentId });
          await this.repository.lockResource("attachment", attachmentId, tx);
          await tx.attachment.delete({ where: { id: attachmentId } });
        }
        await tx.record.delete({ where: { id } });
        const displayName = this.recordName(current);
        await this.auditWriter.write({ action: "DELETE", actorUserId: context.actorUserId, beforeData: { id, tableId: current.tableId, displayName, data: current.data, deleted: true }, afterData: { id, purged: true }, metadata: { entityType: "record", eventType: "RESOURCE_PURGED", resourceType: "record", resourceId: id, displayName, recordDisplay: displayName, tableName: current.table.name, purgedAt: new Date().toISOString() }, ipAddress: context.ipAddress, tableId: current.tableId, recordId: id }, tx);
      });
      await this.commitStaged(staged);
    } catch (error) {
      await this.restoreStaged(staged);
      throw error;
    }
  }

  private async purgeTable(id: string, context: Context): Promise<void> {
    await this.repository.transaction(async (tx) => {
      await this.repository.lockResource("table", id, tx);
      const table = await this.repository.findDeletedTable(id, tx);
      if (!table) throw this.notFound();
      if (!table.deletedAt) throw this.notDeleted();
      if (await this.repository.countAnyRecords(id, tx) > 0) throw new ApiException(HttpStatus.CONFLICT, "TRASH_RESOURCE_NOT_EMPTY", "数据表仍包含 Record，不能级联永久删除", { tableId: id });
      const deps = await this.repository.activeRelationDependencies(id, tx);
      if (deps.length > 0) throw new ApiException(HttpStatus.CONFLICT, "TRASH_RESOURCE_IN_USE", "数据表仍被关联字段使用", { relationFieldIds: deps.map((dep) => dep.id), sourceTableIds: deps.map((dep) => dep.tableId) });
      await tx.viewFilter.deleteMany({ where: { view: { tableId: id } } });
      await tx.viewSort.deleteMany({ where: { view: { tableId: id } } });
      await tx.viewGroup.deleteMany({ where: { view: { tableId: id } } });
      await tx.view.deleteMany({ where: { tableId: id } });
      await tx.fieldOption.deleteMany({ where: { field: { tableId: id } } });
      await tx.dataField.deleteMany({ where: { tableId: id } });
      await tx.tablePermission.deleteMany({ where: { tableId: id } });
      await tx.dataTable.delete({ where: { id } });
      await this.auditWriter.write({ action: "DELETE", actorUserId: context.actorUserId, beforeData: { id, name: table.name, deleted: true }, afterData: { id, purged: true }, metadata: { entityType: "data_table", eventType: "RESOURCE_PURGED", resourceType: "table", resourceId: id, displayName: table.name, tableName: table.name, purgedAt: new Date().toISOString() }, ipAddress: context.ipAddress, tableId: id }, tx);
    });
  }

  private async purgeField(id: string, context: Context): Promise<void> {
    await this.repository.transaction(async (tx) => {
      await this.repository.lockResource("field", id, tx);
      const field = await this.repository.findDeletedField(id, tx);
      if (!field) throw this.notFound();
      if (!field.deletedAt) throw this.notDeleted();
      if (await this.repository.countAnyRecords(field.tableId, tx) > 0) throw new ApiException(HttpStatus.CONFLICT, "TRASH_RESOURCE_IN_USE", "字段所属数据表仍包含 Record", { tableId: field.tableId });
      const [filters, sorts, groups] = await this.repository.fieldDependencies(id, tx);
      const dependencies = await this.fieldDependencies.getDependencies(field, tx);
      const dependencyTypes = [...new Set([
        ...(filters.length ? ["view_filter"] : []),
        ...(sorts.length ? ["view_sort"] : []),
        ...(groups.length ? ["view_group"] : []),
        ...dependencies.types,
      ])];
      if (dependencyTypes.length > 0) throw new ApiException(HttpStatus.CONFLICT, "TRASH_RESOURCE_IN_USE", "字段仍被其他结构引用", { dependencyTypes });
      await tx.fieldOption.deleteMany({ where: { fieldId: id } });
      await tx.dataField.delete({ where: { id } });
      await this.auditWriter.write({ action: "DELETE", actorUserId: context.actorUserId, beforeData: { id, name: field.name, tableId: field.tableId, deleted: true }, afterData: { id, purged: true }, metadata: { entityType: "data_field", eventType: "RESOURCE_PURGED", resourceType: "field", resourceId: id, displayName: field.name, tableName: field.table.name, tableId: field.tableId, purgedAt: new Date().toISOString() }, ipAddress: context.ipAddress, tableId: field.tableId }, tx);
    });
  }

  private async purgeView(id: string, context: Context): Promise<void> {
    await this.repository.transaction(async (tx) => {
      await this.repository.lockResource("view", id, tx);
      const view = await this.repository.findDeletedView(id, tx);
      if (!view) throw this.notFound();
      if (!view.deletedAt) throw this.notDeleted();
      await tx.viewFilter.deleteMany({ where: { viewId: id } });
      await tx.viewSort.deleteMany({ where: { viewId: id } });
      await tx.viewGroup.deleteMany({ where: { viewId: id } });
      await tx.view.delete({ where: { id } });
      await this.auditWriter.write({ action: "DELETE", actorUserId: context.actorUserId, beforeData: { id, name: view.name, tableId: view.tableId, config: view.config, filters: view.filters, sorts: view.sorts, groups: view.groups, deleted: true }, afterData: { id, purged: true }, metadata: { entityType: "view", eventType: "RESOURCE_PURGED", resourceType: "view", resourceId: id, displayName: view.name, tableName: view.table.name, tableId: view.tableId, purgedAt: new Date().toISOString() }, ipAddress: context.ipAddress, tableId: view.tableId }, tx);
    });
  }

  private async purgeAttachment(id: string, context: Context): Promise<void> {
    const attachment = await this.repository.findAttachment(id);
    if (!attachment) throw this.notFound();
    const deletedLink = attachment.recordAttachments.find((link) => link.deletedAt !== null);
    if (!deletedLink && (!attachment.deletedAt || attachment.recordAttachments.length > 0)) throw this.notDeleted();
    const others = deletedLink ? attachment.recordAttachments.filter((link) => link.id !== deletedLink.id) : [];
    const deleteMetadata = others.length === 0;
    const staged = deleteMetadata ? await this.stageAttachments([id]) : [];
    try {
      await this.repository.transaction(async (tx) => {
        if (deletedLink) await this.repository.lockRecord(deletedLink.recordId, tx);
        await this.repository.lockResource("attachment", id, tx);
        const current = await this.repository.findAttachment(id, tx);
        if (!current) throw this.notFound();
        const currentLink = deletedLink ? current.recordAttachments.find((link) => link.id === deletedLink.id && link.deletedAt !== null) : undefined;
        if (deletedLink && !currentLink) throw this.notDeleted();
        if (!deletedLink && (!current.deletedAt || current.recordAttachments.length > 0)) throw this.notDeleted();
        const currentOthers = currentLink ? current.recordAttachments.filter((link) => link.id !== currentLink.id) : [];
        if (deleteMetadata && currentOthers.length > 0) throw new ApiException(HttpStatus.CONFLICT, "TRASH_RESOURCE_IN_USE", "附件仍有其他 active 或 recoverable 链接", { attachmentId: id, linkCount: currentOthers.length });
        if (!deleteMetadata && currentOthers.length === 0) throw new ApiException(HttpStatus.CONFLICT, "TRASH_RESOURCE_IN_USE", "附件链接状态已变化，请刷新后重试", { attachmentId: id });
        if (deleteMetadata) {
          await tx.attachment.delete({ where: { id } });
        } else if (currentLink) {
          await tx.recordAttachment.delete({ where: { id: currentLink.id } });
        }
        const auditLink = currentLink ?? current.recordAttachments[0];
        await this.auditWriter.write({ action: "DELETE", actorUserId: context.actorUserId, beforeData: { id, filename: current.originalName, size: current.fileSize.toString(), position: auditLink?.position ?? null, deleted: true }, afterData: { id, purged: true }, metadata: { entityType: "attachment", eventType: "RESOURCE_PURGED", resourceType: "attachment", resourceId: id, displayName: current.originalName, filename: current.originalName, tableName: auditLink?.record.table.name, purgedAt: new Date().toISOString() }, ipAddress: context.ipAddress, tableId: auditLink?.record.tableId ?? null, recordId: auditLink?.recordId ?? null }, tx);
      });
      await this.commitStaged(staged);
    } catch (error) { await this.restoreStaged(staged); throw error; }
  }

  private async checkUnique(
    tableId: string,
    fields: Array<{ id: string; name: string; fieldType: string; required: boolean; readonly: boolean; uniqueValue: boolean; config: unknown; options: Array<{ id: string; position: number; createdAt: Date; deletedAt: Date | null }> }>,
    data: AnyRecord,
    excludedId: string | undefined,
    tx: Prisma.TransactionClient,
    rows?: Array<{ id: string; data: unknown }>,
  ): Promise<void> {
    const uniqueFields = fields.filter((entry) => entry.uniqueValue).sort((left, right) => left.id.localeCompare(right.id));
    await this.records.acquireUniqueLocks(tableId, uniqueFields.map((field) => field.id), tx);
    for (const field of uniqueFields) {
      const candidates = rows ?? [{ id: excludedId ?? "", data }];
      for (const candidate of candidates) {
        const raw = rows ? this.object(candidate.data)[field.id] : data[field.id];
        const normalized = this.values.normalize(field, raw, {
          enforceReadonly: false,
          enforceRequired: false,
          allowExistingDeletedOptionIds: new Set(field.options.filter((option) => option.deletedAt).map((option) => option.id)),
        });
        if (normalized.blank) continue;
        const conflict = await this.records.findUniqueConflict(
          tableId,
          field.id,
          normalized.value as Exclude<JsonValue, null>,
          candidate.id ? [candidate.id] : [],
          tx,
        );
        if (conflict) throw new ApiException(HttpStatus.CONFLICT, "UNIQUE_FIELD_CONFLICT", "字段值已被其他 Record 使用", { fieldId: field.id, fieldName: field.name, conflictingRecordId: conflict.id });
      }
    }
  }

  private async validateFieldDependencies(
    field: { id: string; tableId: string; fieldType: string; config: unknown },
    tx: Prisma.TransactionClient,
  ): Promise<void> {
    if (!isFieldType(field.fieldType)) throw this.restoreConflict("字段类型不受支持", { fieldId: field.id });
    try {
      this.config.normalize(field.fieldType, field.config);
    } catch (error: unknown) {
      throw this.restoreConflict("字段配置不兼容", { fieldId: field.id, cause: this.errorCode(error, "INVALID_FIELD_CONFIG") });
    }
    try {
      if (field.fieldType === "relation") {
        const targetId = this.objectValue(field.config, "targetTableId");
        if (typeof targetId !== "string" || !(await this.repository.activeTable(targetId, tx))) {
          throw new Error("relation target unavailable");
        }
      }
      if (field.fieldType === "formula") {
        await this.formulaMetadata.validate(field.tableId, field.config, field.id, tx);
      }
      if (field.fieldType === "lookup" || field.fieldType === "rollup") {
        await this.computedConfig.validate(field.tableId, field.fieldType, field.config, tx);
      }
    } catch (error: unknown) {
      throw new ApiException(HttpStatus.CONFLICT, "TRASH_RESTORE_DEPENDENCY_CONFLICT", "字段依赖与当前 Schema 不兼容", { fieldId: field.id, cause: this.errorCode(error, "DEPENDENCY_NOT_ACTIVE") });
    }
  }

  private async stageAttachments(ids: string[]) {
    const staged: Array<{ originalPath: string; stagedPath: string; attachmentId: string }> = [];
    for (const id of ids) {
      const attachment = await this.repository.findAttachment(id);
      if (!attachment) continue;
      try {
        staged.push(await this.storage.stagePurge(attachment.id, attachment.storagePath));
      } catch (error: unknown) {
        if (this.errorCode(error, "") !== "ATTACHMENT_FILE_MISSING") throw error;
        // Missing bytes cannot be recovered; metadata-only purge remains deterministic.
      }
    }
    return staged;
  }

  private commitStaged(staged: Array<{ stagedPath: string }>): Promise<void> { return Promise.all(staged.map((entry) => this.storage.commitStagedPurge(entry.stagedPath))).then(() => undefined); }
  private restoreStaged(staged: Array<{ originalPath: string; stagedPath: string }>): Promise<void> { return Promise.all(staged.map((entry) => this.storage.restoreStagedPurge(entry.originalPath, entry.stagedPath))).then(() => undefined); }

  private toItem(resourceType: TrashResourceType, input: unknown): TrashItemDto {
    const row = this.object(input);
    const links = Array.isArray(row.recordAttachments) ? row.recordAttachments : [];
    const attachmentLink = resourceType === "attachment" ? this.object(links[0]) : {};
    const record = this.object(attachmentLink.record);
    const recordTable = this.object(record.table);
    const rowTable = this.object(row.table);
    const tableId = resourceType === "table" ? String(row.id) : resourceType === "record" ? String(rowTable.id) : resourceType === "attachment" ? this.optionalString(recordTable.id) : this.optionalString(rowTable.id);
    const tableName = resourceType === "table" ? String(row.name) : resourceType === "record" ? this.optionalString(rowTable.name) : resourceType === "attachment" ? this.optionalString(recordTable.name) : this.optionalString(rowTable.name);
    const name = resourceType === "record" ? this.recordName(row) : resourceType === "attachment" ? String(row.originalName) : String(row.name);
    const deletedAtValue = row.deletedAt instanceof Date ? row.deletedAt : attachmentLink.deletedAt instanceof Date ? attachmentLink.deletedAt : new Date(String(row.deletedAt));
    const deletedAt = deletedAtValue.toISOString();
    return { resourceType, id: String(row.id), name, tableId, tableName, deletedAt, restorable: true, purgeable: true, blockedReason: null, metadata: resourceType === "attachment" ? { recordId: this.optionalString(attachmentLink.recordId), fieldId: this.optionalString(attachmentLink.fieldId), recordVersion: typeof record.version === "bigint" ? Number(record.version) : null } : undefined };
  }

  private recordName(record: AnyRecord): string {
    const table = record.table as AnyRecord | undefined;
    const primary = table?.primaryFieldId;
    const value = primary ? this.object(record.data)[String(primary)] : undefined;
    const primaryField = this.object(table?.primaryField);
    if (primaryField.fieldType === "single_select" && typeof value === "string") {
      const options = Array.isArray(primaryField.options) ? primaryField.options : [];
      const option = options.map((entry) => this.object(entry)).find((entry) => entry.id === value);
      if (typeof option?.label === "string" && option.label.trim()) return option.label;
    }
    if ((typeof value === "string" && value.trim()) || typeof value === "number" || typeof value === "boolean") return String(value);
    return `Record ${String(record.id).slice(0, 8)}`;
  }
  private object(value: unknown): AnyRecord { return typeof value === "object" && value !== null && !Array.isArray(value) ? value as AnyRecord : {}; }
  private objectValue(value: unknown, key: string): unknown { return this.object(value)[key]; }
  private optionalString(value: unknown): string | null { return typeof value === "string" ? value : null; }
  private parseDate(value: string | undefined, field: string): Date | undefined {
    if (value === undefined) return undefined;
    if (!ISO_DATETIME.test(value)) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_TRASH_QUERY", "回收站时间参数必须是明确的 ISO date-time", { field });
    const parsed = new Date(value);
    if (!Number.isFinite(parsed.getTime())) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_TRASH_QUERY", "回收站时间参数不合法", { field });
    return parsed;
  }
  private errorCode(error: unknown, fallback: string): string {
    if (!(error instanceof ApiException)) return fallback;
    const response = error.getResponse();
    return typeof response === "object" && response !== null && "code" in response && typeof response.code === "string" ? response.code : fallback;
  }
  private assertUuid(id: string): void { if (!UUID.test(id)) throw this.notFound(); }
  private notFound(): ApiException { return new ApiException(HttpStatus.NOT_FOUND, "TRASH_ITEM_NOT_FOUND", "回收站资源不存在"); }
  private notDeleted(): ApiException { return new ApiException(HttpStatus.CONFLICT, "TRASH_RESOURCE_NOT_DELETED", "资源当前未处于删除状态"); }
  private restoreConflict(message: string, details: Record<string, unknown> = {}): ApiException { return new ApiException(HttpStatus.CONFLICT, "TRASH_RESTORE_CONFLICT", message, details); }
}
