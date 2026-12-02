import { Injectable } from "@nestjs/common";

import { PrismaService } from "../../database/prisma.service";
import type { Prisma } from "../../generated/prisma/client";
import type { RecordField, StoredRecord } from "../records/records.repository";

type DatabaseClient = Prisma.TransactionClient | PrismaService;

const recordTableInclude = {
  table: {
    select: { id: true, name: true, primaryFieldId: true, deletedAt: true },
  },
} satisfies Prisma.RecordInclude;

const recordFieldInclude = {
  options: {
    orderBy: [
      { position: "asc" as const },
      { createdAt: "asc" as const },
      { id: "asc" as const },
    ],
  },
} satisfies Prisma.DataFieldInclude;

@Injectable()
export class ComputedFieldsRepository {
  constructor(private readonly prisma: PrismaService) {}

  listEdges(
    sourceRecordIds: string[],
    relationFieldIds: string[],
    client: DatabaseClient = this.prisma,
  ) {
    if (sourceRecordIds.length === 0 || relationFieldIds.length === 0) return Promise.resolve([]);
    return client.recordRelation.findMany({
      where: {
        sourceRecordId: { in: sourceRecordIds },
        sourceFieldId: { in: relationFieldIds },
        deletedAt: null,
      },
      select: {
        id: true,
        sourceRecordId: true,
        sourceFieldId: true,
        targetRecordId: true,
        position: true,
        createdAt: true,
      },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    });
  }

  findRecords(
    recordIds: string[],
    client: DatabaseClient = this.prisma,
  ): Promise<StoredRecord[]> {
    if (recordIds.length === 0) return Promise.resolve([]);
    return client.record.findMany({
      where: { id: { in: recordIds } },
      include: recordTableInclude,
    });
  }

  listFields(
    tableIds: string[],
    client: DatabaseClient = this.prisma,
  ): Promise<RecordField[]> {
    if (tableIds.length === 0) return Promise.resolve([]);
    return client.dataField.findMany({
      where: { tableId: { in: tableIds }, deletedAt: null, table: { deletedAt: null } },
      include: recordFieldInclude,
      orderBy: [{ tableId: "asc" }, { position: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    });
  }
}
