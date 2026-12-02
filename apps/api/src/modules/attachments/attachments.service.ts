import { HttpStatus, Injectable } from "@nestjs/common";

import type { AttachmentFieldConfig, AttachmentMutationResponse } from "@internal-multitable/shared";

import { ApiException } from "../../common/api.exception";
import type { Prisma } from "../../generated/prisma/client";
import { AuditWriter } from "../audit/audit-writer.service";
import type { AuthUserDto } from "../auth/auth.types";
import { PermissionService } from "../permissions/permissions.service";
import type { AdminActionContext } from "../users/users.service";
import { MAX_ATTACHMENT_FILES_PER_REQUEST } from "./attachment.constants";
import { assertAttachmentRequestSize, AttachmentFileValidator } from "./attachment-file-validator";
import { AttachmentMaterializerService } from "./attachment-materializer.service";
import { AttachmentStorageService } from "./attachment-storage.service";
import { AttachmentsRepository, type AttachmentLink } from "./attachments.repository";
import type {
  AttachmentDownload,
  AttachmentUploadFile,
  StoredAttachmentFile,
} from "./attachments.types";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type ActiveRecord = NonNullable<Awaited<ReturnType<AttachmentsRepository["findActiveRecord"]>>>;
type ActiveField = NonNullable<Awaited<ReturnType<AttachmentsRepository["findActiveField"]>>>;

@Injectable()
export class AttachmentsService {
  constructor(
    private readonly repository: AttachmentsRepository,
    private readonly validator: AttachmentFileValidator,
    private readonly storage: AttachmentStorageService,
    private readonly materializer: AttachmentMaterializerService,
    private readonly permissions: PermissionService,
    private readonly auditWriter: AuditWriter,
  ) {}

  async upload(
    recordId: string,
    fieldId: string,
    expectedVersion: number,
    files: AttachmentUploadFile[],
    user: AuthUserDto,
    context: AdminActionContext,
  ): Promise<AttachmentMutationResponse> {
    const stored: StoredAttachmentFile[] = [];
    try {
      this.assertRequestFiles(files);
      const { record, config } = await this.requireMutationContext(recordId, fieldId, user);
      this.assertVersion(record, expectedVersion);
      const existing = await this.repository.listActiveFieldLinks(recordId, fieldId);
      this.assertFieldLimit(config, existing.length + files.length);

      const validated = [];
      for (const file of files) validated.push(await this.validator.validate(file));
      assertAttachmentRequestSize(validated.map((file) => file.size));
      for (const [index, file] of files.entries()) {
        stored.push(await this.storage.store(file, validated[index]!));
      }

      return await this.repository.transaction(async (transaction) => {
        const current = await this.requireRecord(recordId, transaction);
        const currentField = await this.requireAttachmentField(fieldId, current.tableId, transaction);
        this.assertReadonly(currentField);
        this.assertVersion(current, expectedVersion);
        const currentConfig = this.fieldConfig(currentField);
        const before = await this.repository.listActiveFieldLinks(recordId, fieldId, transaction);
        this.assertFieldLimit(currentConfig, before.length + stored.length);
        await this.incrementVersion(current.id, expectedVersion, context.actorUserId, transaction);
        for (const [index, file] of stored.entries()) {
          await this.repository.createAttachment(
            {
              id: file.id,
              originalName: file.originalName,
              storedName: file.storedName,
              storagePath: file.storagePath,
              mimeType: file.mimeType,
              fileSize: BigInt(file.fileSize),
              sha256: file.sha256,
              uploadedById: context.actorUserId,
            },
            transaction,
          );
          await this.repository.createLink(
            {
              recordId,
              fieldId,
              attachmentId: file.id,
              position: before.length + index,
            },
            transaction,
          );
        }
        const after = await this.repository.listActiveFieldLinks(recordId, fieldId, transaction);
        await this.auditWriter.write(
          {
            action: "UPDATE",
            actorUserId: context.actorUserId,
            beforeData: { attachments: this.auditValues(before), version: expectedVersion },
            afterData: { attachments: this.auditValues(after), version: expectedVersion + 1 },
            ipAddress: context.ipAddress,
            metadata: {
              entityType: "record_attachment",
              eventType: "ATTACHMENT_UPLOADED",
              fieldId,
              attachmentIds: stored.map((file) => file.id),
              fileCount: stored.length,
            },
            tableId: current.tableId,
            recordId,
          },
          transaction,
        );
        return this.mutationResponse(recordId, expectedVersion + 1, fieldId, after);
      });
    } catch (error: unknown) {
      await Promise.all(stored.map((file) => this.storage.removeFinal(file.finalPath)));
      throw await this.translateTransactionConflict(error, recordId, expectedVersion);
    } finally {
      await this.storage.cleanupUploads(files);
    }
  }

  async remove(
    recordId: string,
    fieldId: string,
    attachmentId: string,
    expectedVersion: number,
    user: AuthUserDto,
    context: AdminActionContext,
  ): Promise<AttachmentMutationResponse> {
    const { record } = await this.requireMutationContext(recordId, fieldId, user);
    this.assertVersion(record, expectedVersion);
    try {
      return await this.repository.transaction(async (transaction) => {
      const current = await this.requireRecord(recordId, transaction);
      const field = await this.requireAttachmentField(fieldId, current.tableId, transaction);
      this.assertReadonly(field);
      this.assertVersion(current, expectedVersion);
      const before = await this.repository.listActiveFieldLinks(recordId, fieldId, transaction);
      const link = before.find((candidate) => candidate.attachmentId === attachmentId);
      if (!link) throw this.attachmentNotFound();
      await this.incrementVersion(recordId, expectedVersion, context.actorUserId, transaction);
      const deletedAt = new Date();
      await this.repository.softDeleteLink(link.id, deletedAt, transaction);
      if (await this.repository.countActiveAttachmentLinks(attachmentId, transaction) === 0) {
        await this.repository.softDeleteAttachment(attachmentId, deletedAt, transaction);
      }
      const after = await this.repository.listActiveFieldLinks(recordId, fieldId, transaction);
      await this.repository.updatePositions(
        after,
        after.map((candidate) => candidate.attachmentId),
        transaction,
      );
      const normalizedAfter = await this.repository.listActiveFieldLinks(recordId, fieldId, transaction);
      await this.auditWriter.write(
        {
          action: "DELETE",
          actorUserId: context.actorUserId,
          beforeData: { attachments: this.auditValues(before), version: expectedVersion },
          afterData: { attachments: this.auditValues(normalizedAfter), version: expectedVersion + 1 },
          ipAddress: context.ipAddress,
          metadata: {
            entityType: "record_attachment",
            eventType: "ATTACHMENT_REMOVED",
            fieldId,
            attachmentId,
          },
          tableId: current.tableId,
          recordId,
        },
        transaction,
      );
      return this.mutationResponse(recordId, expectedVersion + 1, fieldId, normalizedAfter);
      });
    } catch (error: unknown) {
      throw await this.translateTransactionConflict(error, recordId, expectedVersion);
    }
  }

  async reorder(
    recordId: string,
    fieldId: string,
    expectedVersion: number,
    attachmentIds: string[],
    user: AuthUserDto,
    context: AdminActionContext,
  ): Promise<AttachmentMutationResponse> {
    const { record } = await this.requireMutationContext(recordId, fieldId, user);
    this.assertVersion(record, expectedVersion);
    try {
      return await this.repository.transaction(async (transaction) => {
      const current = await this.requireRecord(recordId, transaction);
      const field = await this.requireAttachmentField(fieldId, current.tableId, transaction);
      this.assertReadonly(field);
      this.assertVersion(current, expectedVersion);
      const before = await this.repository.listActiveFieldLinks(recordId, fieldId, transaction);
      this.assertCompleteOrder(attachmentIds, before.map((link) => link.attachmentId));
      await this.incrementVersion(recordId, expectedVersion, context.actorUserId, transaction);
      await this.repository.updatePositions(before, attachmentIds, transaction);
      const after = await this.repository.listActiveFieldLinks(recordId, fieldId, transaction);
      await this.auditWriter.write(
        {
          action: "UPDATE",
          actorUserId: context.actorUserId,
          beforeData: { attachmentIds: before.map((link) => link.attachmentId), version: expectedVersion },
          afterData: { attachmentIds, version: expectedVersion + 1 },
          ipAddress: context.ipAddress,
          metadata: {
            entityType: "record_attachment",
            eventType: "ATTACHMENTS_REORDERED",
            fieldId,
          },
          tableId: current.tableId,
          recordId,
        },
        transaction,
      );
      return this.mutationResponse(recordId, expectedVersion + 1, fieldId, after);
      });
    } catch (error: unknown) {
      throw await this.translateTransactionConflict(error, recordId, expectedVersion);
    }
  }

  async download(
    attachmentId: string,
    user: AuthUserDto,
    context: AdminActionContext,
  ): Promise<AttachmentDownload> {
    if (!UUID_PATTERN.test(attachmentId)) throw this.attachmentNotFound();
    const link = await this.repository.findDownloadLink(attachmentId);
    if (!link) throw this.attachmentNotFound();
    if (!user.isAdmin && !(await this.permissions.canViewTable(user.id, link.record.tableId))) {
      throw this.attachmentNotFound();
    }
    const path = await this.storage.readablePath(link.attachment.storagePath);
    await this.auditWriter.write({
      action: "UPDATE",
      actorUserId: context.actorUserId,
      ipAddress: context.ipAddress,
      metadata: {
        entityType: "record_attachment",
        eventType: "ATTACHMENT_DOWNLOADED",
        attachmentId,
        fieldId: link.fieldId,
        filename: link.attachment.originalName,
      },
      tableId: link.record.tableId,
      recordId: link.recordId,
    });
    return {
      id: attachmentId,
      recordId: link.recordId,
      fieldId: link.fieldId,
      tableId: link.record.tableId,
      originalName: link.attachment.originalName,
      mimeType: link.attachment.mimeType ?? "application/octet-stream",
      fileSize: this.safeSize(link.attachment.fileSize),
      path,
    };
  }

  private async requireMutationContext(recordId: string, fieldId: string, user: AuthUserDto) {
    const record = await this.requireRecord(recordId);
    const field = await this.requireAttachmentField(fieldId, record.tableId);
    this.assertReadonly(field);
    if (!user.isAdmin) await this.permissions.requireEdit(user.id, record.tableId);
    return { record, field, config: this.fieldConfig(field) };
  }

  private async requireRecord(recordId: string, transaction?: Prisma.TransactionClient): Promise<ActiveRecord> {
    if (!UUID_PATTERN.test(recordId)) throw this.recordNotFound();
    const record = await this.repository.findActiveRecord(recordId, transaction);
    if (!record) throw this.recordNotFound();
    return record;
  }

  private async requireAttachmentField(
    fieldId: string,
    tableId: string,
    transaction?: Prisma.TransactionClient,
  ): Promise<ActiveField> {
    if (!UUID_PATTERN.test(fieldId)) throw this.attachmentFieldInvalid();
    const field = await this.repository.findActiveField(fieldId, transaction);
    if (!field || field.tableId !== tableId || field.fieldType !== "attachment") {
      throw this.attachmentFieldInvalid();
    }
    return field;
  }

  private fieldConfig(field: Pick<ActiveField, "config">): AttachmentFieldConfig {
    if (typeof field.config !== "object" || field.config === null || Array.isArray(field.config)) {
      throw this.attachmentFieldInvalid();
    }
    const config = field.config as Record<string, unknown>;
    if (typeof config.multiple !== "boolean" || typeof config.maxFiles !== "number" ||
      !Number.isInteger(config.maxFiles) || config.maxFiles < 1 || config.maxFiles > 20 ||
      (!config.multiple && config.maxFiles !== 1)) {
      throw this.attachmentFieldInvalid();
    }
    return { multiple: config.multiple, maxFiles: config.maxFiles };
  }

  private assertRequestFiles(files: AttachmentUploadFile[]): void {
    if (files.length < 1 || files.length > MAX_ATTACHMENT_FILES_PER_REQUEST) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        "FILE_COUNT_EXCEEDED",
        "单次请求必须上传 1 到 20 个文件",
        { maxFiles: MAX_ATTACHMENT_FILES_PER_REQUEST },
      );
    }
  }

  private assertFieldLimit(config: AttachmentFieldConfig, count: number): void {
    if (count > config.maxFiles) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        "ATTACHMENT_LIMIT_EXCEEDED",
        "附件数量超过字段限制",
        { maxFiles: config.maxFiles, actualFiles: count },
      );
    }
  }

  private assertReadonly(field: Pick<ActiveField, "id" | "name" | "readonly">): void {
    if (field.readonly) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        "READONLY_FIELD_WRITE",
        "只读附件字段不能修改",
        { fieldId: field.id, fieldName: field.name },
      );
    }
  }

  private assertVersion(record: Pick<ActiveRecord, "id" | "version">, expectedVersion: number): void {
    const actualVersion = this.versionNumber(record.version);
    if (actualVersion !== expectedVersion) throw this.versionConflict(record.id, expectedVersion, actualVersion);
  }

  private async incrementVersion(
    recordId: string,
    expectedVersion: number,
    actorUserId: string,
    transaction: Prisma.TransactionClient,
  ): Promise<void> {
    const result = await this.repository.conditionalIncrementVersion(
      recordId,
      BigInt(expectedVersion),
      actorUserId,
      transaction,
    );
    if (result.count === 1) return;
    const current = await this.repository.findRecordVersion(recordId, transaction);
    if (!current || current.deletedAt !== null) throw this.recordNotFound();
    throw this.versionConflict(recordId, expectedVersion, this.versionNumber(current.version));
  }

  private assertCompleteOrder(input: string[], active: string[]): void {
    const ids = new Set(input);
    const activeIds = new Set(active);
    if (ids.size !== input.length || input.length !== active.length || input.some((id) => !activeIds.has(id))) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        "ATTACHMENT_REORDER_INVALID",
        "附件排序必须包含当前字段全部 active 附件且不能重复",
      );
    }
  }

  private mutationResponse(
    recordId: string,
    version: number,
    fieldId: string,
    links: AttachmentLink[],
  ): AttachmentMutationResponse {
    return {
      recordId,
      version,
      attachments: {
        [fieldId]: links.map((link) => this.materializer.toDto(link, true)),
      },
    };
  }

  private auditValues(links: AttachmentLink[]) {
    return links.map((link) => ({
      id: link.attachmentId,
      name: link.attachment.originalName,
      size: this.safeSize(link.attachment.fileSize),
      position: link.position,
    }));
  }

  private safeSize(size: bigint): number {
    const value = Number(size);
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new ApiException(HttpStatus.INTERNAL_SERVER_ERROR, "INVALID_ATTACHMENT_METADATA", "附件 metadata 不合法");
    }
    return value;
  }

  private versionNumber(version: bigint): number {
    const value = Number(version);
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new ApiException(HttpStatus.INTERNAL_SERVER_ERROR, "INVALID_RECORD_VERSION", "Record version 不合法");
    }
    return value;
  }

  private versionConflict(recordId: string, expectedVersion: number, actualVersion: number): ApiException {
    return new ApiException(
      HttpStatus.CONFLICT,
      "RECORD_VERSION_CONFLICT",
      "Record 已被其他请求修改，请刷新后重试",
      { recordId, expectedVersion, actualVersion },
    );
  }

  private async translateTransactionConflict(error: unknown, recordId: string, expectedVersion: number): Promise<unknown> {
    if (!this.hasPrismaCode(error, "P2034")) return error;
    const current = await this.repository.findRecordVersion(recordId);
    if (!current || current.deletedAt !== null) return this.recordNotFound();
    return this.versionConflict(recordId, expectedVersion, this.versionNumber(current.version));
  }

  private hasPrismaCode(error: unknown, code: string): boolean {
    return typeof error === "object" && error !== null && "code" in error && error.code === code;
  }

  private recordNotFound(): ApiException {
    return new ApiException(HttpStatus.NOT_FOUND, "RECORD_NOT_FOUND", "Record 不存在或已删除");
  }

  private attachmentFieldInvalid(): ApiException {
    return new ApiException(HttpStatus.BAD_REQUEST, "ATTACHMENT_FIELD_INVALID", "附件字段不存在、不属于该 Record 或类型不正确");
  }

  private attachmentNotFound(): ApiException {
    return new ApiException(HttpStatus.NOT_FOUND, "ATTACHMENT_NOT_FOUND", "附件不存在或不可访问");
  }
}
