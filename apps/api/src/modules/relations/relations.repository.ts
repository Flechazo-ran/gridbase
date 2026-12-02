import { Injectable } from "@nestjs/common";

import { PrismaService } from "../../database/prisma.service";
import { Prisma } from "../../generated/prisma/client";

export type RelationDatabaseClient = Prisma.TransactionClient | PrismaService;

@Injectable()
export class RelationsRepository {
  constructor(private readonly prisma: PrismaService) {}

  findActiveField(fieldId: string, client: RelationDatabaseClient = this.prisma) {
    return client.dataField.findFirst({
      where: { id: fieldId, deletedAt: null, table: { deletedAt: null } },
      include: { table: { select: { id: true, deletedAt: true } } },
    });
  }

  findActiveTable(tableId: string, client: RelationDatabaseClient = this.prisma) {
    return client.dataTable.findFirst({
      where: { id: tableId, deletedAt: null },
      select: { id: true, primaryFieldId: true },
    });
  }

  listFields(tableId: string, client: RelationDatabaseClient = this.prisma) {
    return client.dataField.findMany({
      where: { tableId, deletedAt: null },
      include: { table: { select: { primaryFieldId: true } }, options: { orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }] } },
    });
  }

  findRecords(ids: string[], client: RelationDatabaseClient = this.prisma) {
    if (ids.length === 0) return Promise.resolve([]);
    return client.record.findMany({ where: { id: { in: ids } }, select: { id: true, tableId: true, data: true, deletedAt: true } });
  }

  listEdges(sourceRecordIds: string[], sourceFieldIds: string[], client: RelationDatabaseClient = this.prisma) {
    if (sourceRecordIds.length === 0 || sourceFieldIds.length === 0) return Promise.resolve([]);
    return client.recordRelation.findMany({
      where: { sourceRecordId: { in: sourceRecordIds }, sourceFieldId: { in: sourceFieldIds }, deletedAt: null },
      orderBy: [{ sourceRecordId: "asc" }, { sourceFieldId: "asc" }, { position: "asc" }, { createdAt: "asc" }],
    });
  }

  listFieldEdges(sourceRecordId: string, sourceFieldId: string, client: RelationDatabaseClient) {
    return client.recordRelation.findMany({
      where: { sourceRecordId, sourceFieldId, deletedAt: null },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    });
  }

  softDeleteFieldEdges(sourceRecordId: string, sourceFieldId: string, deletedAt: Date, client: RelationDatabaseClient) {
    return client.recordRelation.updateMany({ where: { sourceRecordId, sourceFieldId, deletedAt: null }, data: { deletedAt } });
  }

  findLatestEdge(sourceRecordId: string, sourceFieldId: string, targetRecordId: string, client: RelationDatabaseClient) {
    return client.recordRelation.findFirst({
      where: { sourceRecordId, sourceFieldId, targetRecordId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
  }

  restoreEdge(id: string, position: number, client: RelationDatabaseClient) {
    return client.recordRelation.update({ where: { id }, data: { deletedAt: null, position } });
  }

  createEdge(sourceRecordId: string, sourceFieldId: string, targetRecordId: string, position: number, client: RelationDatabaseClient) {
    return client.recordRelation.create({ data: { sourceRecordId, sourceFieldId, targetRecordId, position } });
  }

  async listOptionRecords(tableId: string, primaryFieldId: string, search: string | undefined, limit: number, offset: number, client: RelationDatabaseClient = this.prisma) {
    const pattern = search ? `%${search}%` : undefined;
    const filter = pattern ? Prisma.sql`AND (
      COALESCE(r.data ->> ${primaryFieldId}, '') ILIKE ${pattern}
      OR EXISTS (
        SELECT 1 FROM field_options o
        WHERE o.field_id = ${primaryFieldId}::uuid
          AND o.id::text = r.data ->> ${primaryFieldId}
          AND o.label ILIKE ${pattern}
      )
      OR EXISTS (
        SELECT 1 FROM data_fields f
        WHERE f.table_id = r.table_id
          AND f.deleted_at IS NULL
        AND f.name IN ('单位简称', '标准编号')
          AND COALESCE(r.data ->> f.id::text, '') ILIKE ${pattern}
      )
    )` : Prisma.empty;
    const [ids, counts] = await Promise.all([
      client.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT r.id FROM records r
        WHERE r.table_id = ${tableId}::uuid AND r.deleted_at IS NULL ${filter}
        ORDER BY r.created_at ASC, r.id ASC LIMIT ${limit} OFFSET ${offset}
      `),
      client.$queryRaw<Array<{ count: bigint }>>(Prisma.sql`
        SELECT COUNT(*)::bigint AS count FROM records r
        WHERE r.table_id = ${tableId}::uuid AND r.deleted_at IS NULL ${filter}
      `),
    ]);
    const orderedIds = ids.map((item) => item.id);
    const records = await this.findRecords(orderedIds, client);
    const byId = new Map(records.map((record) => [record.id, record]));
    return { items: orderedIds.flatMap((id) => byId.get(id) ? [byId.get(id)!] : []), total: Number(counts[0]?.count ?? 0) };
  }
}
