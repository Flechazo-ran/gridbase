import { Injectable } from "@nestjs/common";

import { PrismaService } from "../../database/prisma.service";
import type { Prisma } from "../../generated/prisma/client";

type DatabaseClient = PrismaService | Prisma.TransactionClient;

const linkInclude = {
  attachment: true,
} satisfies Prisma.RecordAttachmentInclude;

const downloadInclude = {
  attachment: true,
  record: {
    include: {
      table: { select: { id: true, name: true, deletedAt: true } },
    },
  },
  field: { select: { id: true, tableId: true, fieldType: true, deletedAt: true } },
} satisfies Prisma.RecordAttachmentInclude;

export type AttachmentLink = Prisma.RecordAttachmentGetPayload<{ include: typeof linkInclude }>;
export type AttachmentDownloadLink = Prisma.RecordAttachmentGetPayload<{ include: typeof downloadInclude }>;

@Injectable()
export class AttachmentsRepository {
  constructor(private readonly prisma: PrismaService) {}

  transaction<T>(operation: (transaction: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(operation, { isolationLevel: "Serializable" });
  }

  findActiveRecord(recordId: string, client: DatabaseClient = this.prisma) {
    return client.record.findFirst({
      where: { id: recordId, deletedAt: null, table: { deletedAt: null } },
      include: { table: { select: { id: true, name: true, deletedAt: true } } },
    });
  }

  findRecordVersion(recordId: string, client: DatabaseClient = this.prisma) {
    return client.record.findUnique({ where: { id: recordId }, select: { version: true, deletedAt: true } });
  }

  findActiveField(fieldId: string, client: DatabaseClient = this.prisma) {
    return client.dataField.findFirst({
      where: { id: fieldId, deletedAt: null, table: { deletedAt: null } },
      include: { table: { select: { id: true, deletedAt: true } } },
    });
  }

  listActiveLinks(
    recordIds: string[],
    fieldIds: string[],
    client: DatabaseClient = this.prisma,
  ): Promise<AttachmentLink[]> {
    if (recordIds.length === 0 || fieldIds.length === 0) return Promise.resolve([]);
    return client.recordAttachment.findMany({
      where: {
        recordId: { in: recordIds },
        fieldId: { in: fieldIds },
        deletedAt: null,
        attachment: { deletedAt: null },
      },
      include: linkInclude,
      orderBy: [{ recordId: "asc" }, { fieldId: "asc" }, { position: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    });
  }

  listActiveFieldLinks(
    recordId: string,
    fieldId: string,
    client: DatabaseClient = this.prisma,
  ): Promise<AttachmentLink[]> {
    return client.recordAttachment.findMany({
      where: { recordId, fieldId, deletedAt: null, attachment: { deletedAt: null } },
      include: linkInclude,
      orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    });
  }

  findActiveLink(
    recordId: string,
    fieldId: string,
    attachmentId: string,
    client: DatabaseClient = this.prisma,
  ): Promise<AttachmentLink | null> {
    return client.recordAttachment.findFirst({
      where: { recordId, fieldId, attachmentId, deletedAt: null, attachment: { deletedAt: null } },
      include: linkInclude,
    });
  }

  findDownloadLink(
    attachmentId: string,
    client: DatabaseClient = this.prisma,
  ): Promise<AttachmentDownloadLink | null> {
    return client.recordAttachment.findFirst({
      where: {
        attachmentId,
        deletedAt: null,
        attachment: { deletedAt: null },
        record: { deletedAt: null, table: { deletedAt: null } },
        field: { deletedAt: null, fieldType: "attachment", table: { deletedAt: null } },
      },
      include: downloadInclude,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
  }

  conditionalIncrementVersion(
    recordId: string,
    expectedVersion: bigint,
    actorUserId: string,
    client: Prisma.TransactionClient,
  ) {
    return client.record.updateMany({
      where: { id: recordId, version: expectedVersion, deletedAt: null },
      data: { version: { increment: 1 }, updatedById: actorUserId },
    });
  }

  createAttachment(
    data: Prisma.AttachmentUncheckedCreateInput,
    client: Prisma.TransactionClient,
  ) {
    return client.attachment.create({ data });
  }

  createLink(
    data: Prisma.RecordAttachmentUncheckedCreateInput,
    client: Prisma.TransactionClient,
  ) {
    return client.recordAttachment.create({ data });
  }

  softDeleteLink(linkId: string, deletedAt: Date, client: Prisma.TransactionClient) {
    return client.recordAttachment.update({ where: { id: linkId }, data: { deletedAt } });
  }

  countActiveAttachmentLinks(attachmentId: string, client: DatabaseClient = this.prisma) {
    return client.recordAttachment.count({ where: { attachmentId, deletedAt: null } });
  }

  softDeleteAttachment(attachmentId: string, deletedAt: Date, client: Prisma.TransactionClient) {
    return client.attachment.update({ where: { id: attachmentId }, data: { deletedAt } });
  }

  async listStoredPaths(client: DatabaseClient = this.prisma): Promise<string[]> {
    return (await client.attachment.findMany({ select: { storagePath: true } }))
      .map((attachment) => attachment.storagePath);
  }

  listStoredAttachments(client: DatabaseClient = this.prisma) {
    return client.attachment.findMany({ select: { id: true } });
  }

  async updatePositions(
    links: AttachmentLink[],
    attachmentIds: string[],
    client: Prisma.TransactionClient,
  ): Promise<void> {
    const byAttachment = new Map(links.map((link) => [link.attachmentId, link.id]));
    for (const [position, attachmentId] of attachmentIds.entries()) {
      await client.recordAttachment.update({
        where: { id: byAttachment.get(attachmentId)! },
        data: { position },
      });
    }
  }
}
