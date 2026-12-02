import { Injectable } from "@nestjs/common";

import type { JsonValue } from "@internal-multitable/shared";

import { PrismaService } from "../../database/prisma.service";
import { Prisma } from "../../generated/prisma/client";

export type ImportExportClient = Prisma.TransactionClient | PrismaService;

@Injectable()
export class ImportExportRepository {
  constructor(private readonly prisma: PrismaService) {}

  transaction<T>(operation: (transaction: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(operation, {
      isolationLevel: "Serializable",
      maxWait: 10_000,
      timeout: 180_000,
    });
  }

  findActiveTable(tableId: string, client: ImportExportClient = this.prisma) {
    return client.dataTable.findFirst({
      where: { id: tableId, deletedAt: null },
      select: { id: true, name: true, primaryFieldId: true },
    });
  }

  listActiveFields(tableId: string, client: ImportExportClient = this.prisma) {
    return client.dataField.findMany({
      where: { tableId, deletedAt: null, table: { deletedAt: null } },
      include: {
        options: {
          orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }],
        },
      },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    });
  }

  listActiveRecordData(tableId: string, client: ImportExportClient = this.prisma) {
    return client.record.findMany({
      where: { tableId, deletedAt: null, table: { deletedAt: null } },
      select: { id: true, data: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
  }

  async assertEdit(userId: string, tableId: string, client: ImportExportClient): Promise<boolean> {
    const user = await client.user.findFirst({
      where: { id: userId, status: "active", deletedAt: null },
      select: { isAdmin: true },
    });
    if (!user) return false;
    if (user.isAdmin) return true;
    const permission = await client.tablePermission.findUnique({
      where: { userId_tableId: { userId, tableId } },
      select: { permission: true },
    });
    return permission?.permission === "edit" || permission?.permission === "manage";
  }

  async canView(userId: string, tableId: string, client: ImportExportClient): Promise<boolean> {
    const user = await client.user.findFirst({
      where: { id: userId, status: "active", deletedAt: null },
      select: { isAdmin: true },
    });
    if (!user) return false;
    if (user.isAdmin) return true;
    const permission = await client.tablePermission.findUnique({
      where: { userId_tableId: { userId, tableId } },
      select: { permission: true },
    });
    return permission?.permission === "view"
      || permission?.permission === "edit"
      || permission?.permission === "manage";
  }

  async acquireUniqueLocks(
    tableId: string,
    fieldIds: string[],
    client: Prisma.TransactionClient,
  ): Promise<void> {
    for (const fieldId of [...new Set(fieldIds)].sort()) {
      const key = `${tableId}:${fieldId}`;
      await client.$queryRaw`
        SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0)) IS NULL AS acquired
      `;
    }
  }

  async createRecords(
    records: Array<{
      id: string;
      tableId: string;
      data: Record<string, JsonValue>;
      actorUserId: string;
    }>,
    client: Prisma.TransactionClient,
  ): Promise<void> {
    for (let offset = 0; offset < records.length; offset += 500) {
      const chunk = records.slice(offset, offset + 500);
      await client.record.createMany({
        data: chunk.map((record) => ({
          id: record.id,
          tableId: record.tableId,
          data: record.data as Prisma.InputJsonObject,
          version: 1,
          createdById: record.actorUserId,
          updatedById: record.actorUserId,
        })),
      });
    }
  }

  async createRelations(
    relations: Array<{
      sourceRecordId: string;
      sourceFieldId: string;
      targetRecordId: string;
      position: number;
    }>,
    client: Prisma.TransactionClient,
  ): Promise<void> {
    for (let offset = 0; offset < relations.length; offset += 1_000) {
      await client.recordRelation.createMany({ data: relations.slice(offset, offset + 1_000) });
    }
  }

  async createRecordAudits(
    entries: Array<{
      actorUserId: string;
      tableId: string;
      recordId: string;
      data: Record<string, JsonValue>;
      metadata: Prisma.InputJsonObject;
      ipAddress: string | null;
    }>,
    client: Prisma.TransactionClient,
  ): Promise<void> {
    for (let offset = 0; offset < entries.length; offset += 500) {
      const chunk = entries.slice(offset, offset + 500);
      await client.auditLog.createMany({
        data: chunk.map((entry) => ({
          action: "CREATE",
          userId: entry.actorUserId,
          tableId: entry.tableId,
          recordId: entry.recordId,
          afterData: { id: entry.recordId, data: entry.data, version: 1 },
          metadata: entry.metadata,
          ipAddress: entry.ipAddress,
        })),
      });
    }
  }
}
