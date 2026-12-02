import { HttpStatus, Injectable } from "@nestjs/common";

import type { AttachmentDto } from "@internal-multitable/shared";

import { ApiException } from "../../common/api.exception";
import type { Prisma } from "../../generated/prisma/client";
import { AttachmentStorageService } from "./attachment-storage.service";
import { AttachmentsRepository } from "./attachments.repository";
import type { AttachmentMaterialization } from "./attachments.types";

interface AttachmentFieldLike {
  id: string;
  fieldType: string;
}

@Injectable()
export class AttachmentMaterializerService {
  constructor(
    private readonly repository: AttachmentsRepository,
    private readonly storage: AttachmentStorageService,
  ) {}

  async materialize(
    recordIds: string[],
    fields: AttachmentFieldLike[],
    transaction?: Prisma.TransactionClient,
  ): Promise<Map<string, AttachmentMaterialization>> {
    const result = new Map(recordIds.map((recordId) => [recordId, { data: {} } as AttachmentMaterialization]));
    const attachmentFields = fields.filter((field) => field.fieldType === "attachment");
    if (recordIds.length === 0 || attachmentFields.length === 0) return result;
    const links = await this.repository.listActiveLinks(
      recordIds,
      attachmentFields.map((field) => field.id),
      transaction,
    );
    const uniqueAttachments = new Map(
      links.map((link) => [link.attachment.id, link.attachment.storagePath]),
    );
    const availability = new Map(await Promise.all(
      [...uniqueAttachments].map(async ([attachmentId, storagePath]) => [
        attachmentId,
        await this.storage.isAvailable(storagePath),
      ] as const),
    ));
    for (const link of links) {
      const state = result.get(link.recordId);
      if (!state) continue;
      const values = state.data[link.fieldId] ?? [];
      values.push(this.toDto(link, availability.get(link.attachment.id) === true));
      state.data[link.fieldId] = values;
    }
    for (const state of result.values()) {
      for (const field of attachmentFields) state.data[field.id] ??= [];
    }
    return result;
  }

  toDto(
    link: Awaited<ReturnType<AttachmentsRepository["listActiveFieldLinks"]>>[number],
    available: boolean,
  ): AttachmentDto {
    const size = Number(link.attachment.fileSize);
    if (!Number.isSafeInteger(size) || size < 0) {
      throw new ApiException(
        HttpStatus.INTERNAL_SERVER_ERROR,
        "INVALID_ATTACHMENT_METADATA",
        "附件 metadata 不合法",
      );
    }
    return {
      id: link.attachment.id,
      name: link.attachment.originalName,
      mimeType: link.attachment.mimeType ?? "application/octet-stream",
      size,
      position: link.position,
      createdAt: link.attachment.createdAt.toISOString(),
      available,
    };
  }
}
