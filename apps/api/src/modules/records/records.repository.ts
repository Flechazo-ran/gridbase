import { Injectable } from "@nestjs/common";

import type { JsonValue } from "@internal-multitable/shared";

import { PrismaService } from "../../database/prisma.service";
import { Prisma } from "../../generated/prisma/client";

type DatabaseClient = Prisma.TransactionClient | PrismaService;

const recordTableInclude = {
  table: {
    select: {
      id: true,
      name: true,
      primaryFieldId: true,
      deletedAt: true,
    },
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

export type StoredRecord = Prisma.RecordGetPayload<{
  include: typeof recordTableInclude;
}>;

export type RecordField = Prisma.DataFieldGetPayload<{
  include: typeof recordFieldInclude;
}>;

@Injectable()
export class RecordsRepository {
  constructor(private readonly prisma: PrismaService) {}

  transaction<T>(
    operation: (transaction: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return this.prisma.$transaction(operation);
  }

  findActiveTable(tableId: string, client: DatabaseClient = this.prisma) {
    return client.dataTable.findFirst({
      where: { id: tableId, deletedAt: null },
      select: { id: true, name: true, primaryFieldId: true },
    });
  }

  listActiveFields(
    tableId: string,
    client: DatabaseClient = this.prisma,
  ): Promise<RecordField[]> {
    return client.dataField.findMany({
      where: { tableId, deletedAt: null, table: { deletedAt: null } },
      include: recordFieldInclude,
      orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    });
  }

  findFieldsByIds(fieldIds: string[], client: DatabaseClient = this.prisma) {
    return client.dataField.findMany({
      where: { id: { in: fieldIds } },
      select: { id: true, tableId: true, deletedAt: true },
    });
  }

  async listActiveRecords(
    tableId: string,
    limit: number,
    offset: number,
    search: string | undefined,
    relationTargetTableIds: string[] = [],
    client: DatabaseClient = this.prisma,
  ): Promise<{ items: StoredRecord[]; total: number }> {
    if (search) {
      return this.searchActiveRecords(tableId, limit, offset, search, relationTargetTableIds, client);
    }
    const where = { tableId, deletedAt: null } satisfies Prisma.RecordWhereInput;
    const [items, total] = await Promise.all([
      client.record.findMany({
        where,
        include: recordTableInclude,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: limit,
        skip: offset,
      }),
      client.record.count({ where }),
    ]);
    return { items, total };
  }

  private async searchActiveRecords(
    tableId: string,
    limit: number,
    offset: number,
    search: string,
    relationTargetTableIds: string[],
    client: DatabaseClient,
  ): Promise<{ items: StoredRecord[]; total: number }> {
    return this.queryActiveRecords(
      tableId,
      limit,
      offset,
      this.searchPredicate(search, relationTargetTableIds),
      Prisma.sql`r.created_at ASC, r.id ASC`,
      client,
    );
  }

  /** Reused by the View query engine so search keeps its Data grid semantics. */
  searchPredicate(search: string, relationTargetTableIds: string[]): Prisma.Sql {
    const pattern = `%${search}%`;
    return Prisma.sql`
      EXISTS (
        SELECT 1
        FROM data_fields AS field
        WHERE field.table_id = r.table_id
          AND field.deleted_at IS NULL
          AND (
            (
              field.field_type IN ('text', 'long_text', 'number', 'currency', 'date', 'checkbox')
              AND COALESCE(r.data ->> field.id::text, '') ILIKE ${pattern}
            )
            OR (
              field.field_type = 'single_select'
              AND EXISTS (
                SELECT 1
                FROM field_options AS option
                WHERE option.field_id = field.id
                  AND option.label ILIKE ${pattern}
                  AND r.data ->> field.id::text = option.id::text
              )
            )
            OR (
              field.field_type = 'multi_select'
              AND jsonb_typeof(r.data -> field.id::text) = 'array'
              AND EXISTS (
                SELECT 1
                FROM field_options AS option
                WHERE option.field_id = field.id
                  AND option.label ILIKE ${pattern}
                  AND (r.data -> field.id::text) ? option.id::text
              )
            )
          )
      )
      OR (
        ${relationTargetTableIds.length > 0 ? Prisma.sql`EXISTS (
          SELECT 1
          FROM record_relations AS relation
          JOIN data_fields AS relation_field ON relation_field.id = relation.source_field_id
          JOIN records AS target_record ON target_record.id = relation.target_record_id
          JOIN data_tables AS target_table ON target_table.id = target_record.table_id
          WHERE relation.source_record_id = r.id
            AND relation.deleted_at IS NULL
            AND relation_field.table_id = r.table_id
            AND relation_field.field_type = 'relation'
            AND relation_field.deleted_at IS NULL
            AND target_table.deleted_at IS NULL
            AND relation_field.config ->> 'targetTableId' = target_table.id::text
            AND target_table.id IN (${Prisma.join(relationTargetTableIds)})
            AND (
            EXISTS (
              SELECT 1 FROM data_fields AS primary_field
              WHERE primary_field.id = target_table.primary_field_id
                AND primary_field.deleted_at IS NULL
                AND (
                  COALESCE(target_record.data ->> primary_field.id::text, '') ILIKE ${pattern}
                  OR (
                    primary_field.field_type = 'single_select'
                    AND EXISTS (
                      SELECT 1
                      FROM field_options AS primary_option
                      WHERE primary_option.field_id = primary_field.id
                        AND primary_option.id::text = target_record.data ->> primary_field.id::text
                        AND primary_option.label ILIKE ${pattern}
                    )
                  )
                )
            )
            OR EXISTS (
              SELECT 1 FROM data_fields AS short_name_field
              WHERE short_name_field.table_id = target_table.id
                AND short_name_field.deleted_at IS NULL
                AND short_name_field.name = '单位简称'
                AND COALESCE(target_record.data ->> short_name_field.id::text, '') ILIKE ${pattern}
            )
            )
        )` : Prisma.sql`FALSE`}
      )
    `;
  }

  async queryActiveRecords(
    tableId: string,
    limit: number,
    offset: number,
    predicate: Prisma.Sql,
    orderBy: Prisma.Sql,
    client: DatabaseClient = this.prisma,
  ): Promise<{ items: StoredRecord[]; total: number }> {
    const [ids, counts] = await Promise.all([
      client.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT r.id
        FROM records AS r
        WHERE r.table_id = ${tableId}::uuid
          AND r.deleted_at IS NULL
          AND ${predicate}
        ORDER BY ${orderBy}
        LIMIT ${limit} OFFSET ${offset}
      `),
      client.$queryRaw<Array<{ count: bigint }>>(Prisma.sql`
        SELECT COUNT(*)::bigint AS count
        FROM records AS r
        WHERE r.table_id = ${tableId}::uuid
          AND r.deleted_at IS NULL
          AND ${predicate}
      `),
    ]);
    const orderedIds = ids.map((entry) => entry.id);
    if (orderedIds.length === 0) {
      return { items: [], total: Number(counts[0]?.count ?? 0) };
    }
    const records = await client.record.findMany({
      where: { id: { in: orderedIds }, tableId, deletedAt: null },
      include: recordTableInclude,
    });
    const byId = new Map(records.map((record) => [record.id, record]));
    return {
      items: orderedIds.flatMap((id) => {
        const record = byId.get(id);
        return record ? [record] : [];
      }),
      total: Number(counts[0]?.count ?? 0),
    };
  }

  findRecordsByIds(
    recordIds: string[],
    client: DatabaseClient = this.prisma,
  ) {
    if (recordIds.length === 0) return Promise.resolve([]);
    return client.record.findMany({
      where: { id: { in: recordIds } },
      select: { id: true, tableId: true, deletedAt: true },
    });
  }

  findOptionsByIds(optionIds: string[], client: DatabaseClient = this.prisma) {
    if (optionIds.length === 0) return Promise.resolve([]);
    return client.fieldOption.findMany({
      where: { id: { in: optionIds } },
      select: { id: true, fieldId: true, deletedAt: true },
    });
  }

  findActiveRecord(
    recordId: string,
    client: DatabaseClient = this.prisma,
  ): Promise<StoredRecord | null> {
    return client.record.findFirst({
      where: { id: recordId, deletedAt: null },
      include: recordTableInclude,
    });
  }

  findActiveRecordsByIds(
    recordIds: string[],
    client: DatabaseClient = this.prisma,
  ): Promise<StoredRecord[]> {
    return client.record.findMany({
      where: { id: { in: recordIds }, deletedAt: null },
      include: recordTableInclude,
    });
  }

  createRecord(
    tableId: string,
    data: Prisma.InputJsonObject,
    actorUserId: string,
    client: DatabaseClient,
  ): Promise<StoredRecord> {
    return client.record.create({
      data: {
        tableId,
        data,
        version: 1,
        createdById: actorUserId,
        updatedById: actorUserId,
      },
      include: recordTableInclude,
    });
  }

  conditionalUpdate(
    recordId: string,
    expectedVersion: bigint,
    data: Prisma.InputJsonObject,
    actorUserId: string,
    client: DatabaseClient,
  ) {
    return client.record.updateMany({
      where: { id: recordId, version: expectedVersion, deletedAt: null },
      data: { data, updatedById: actorUserId, version: { increment: 1 } },
    });
  }

  conditionalSoftDelete(
    recordId: string,
    expectedVersion: bigint,
    actorUserId: string,
    deletedAt: Date,
    client: DatabaseClient,
  ) {
    return client.record.updateMany({
      where: { id: recordId, version: expectedVersion, deletedAt: null },
      data: {
        deletedAt,
        updatedById: actorUserId,
        version: { increment: 1 },
      },
    });
  }

  findRecordVersion(recordId: string, client: DatabaseClient) {
    return client.record.findUnique({
      where: { id: recordId },
      select: { version: true, deletedAt: true },
    });
  }

  async acquireUniqueLocks(
    tableId: string,
    fieldIds: string[],
    client: Prisma.TransactionClient,
  ): Promise<void> {
    for (const fieldId of [...fieldIds].sort()) {
      const key = `${tableId}:${fieldId}`;
      await client.$queryRaw`
        SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0)) IS NULL AS acquired
      `;
    }
  }

  findUniqueConflict(
    tableId: string,
    fieldId: string,
    value: Exclude<JsonValue, null>,
    excludeRecordIds: string[],
    client: DatabaseClient,
  ) {
    return client.record.findFirst({
      where: {
        tableId,
        deletedAt: null,
        ...(excludeRecordIds.length > 0 ? { id: { notIn: excludeRecordIds } } : {}),
        data: { path: [fieldId], equals: value as Prisma.InputJsonValue },
      },
      select: { id: true },
    });
  }

  listActiveRecordData(
    tableId: string,
    client: DatabaseClient = this.prisma,
  ) {
    return client.record.findMany({
      where: { tableId, deletedAt: null },
      select: { id: true, data: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
  }
}
