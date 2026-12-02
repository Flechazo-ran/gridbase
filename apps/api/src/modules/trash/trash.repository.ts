import { Injectable } from "@nestjs/common";

import type { TrashResourceType } from "@internal-multitable/shared";
import { PrismaService } from "../../database/prisma.service";
import { Prisma } from "../../generated/prisma/client";

type DatabaseClient = PrismaService | Prisma.TransactionClient;

interface TrashListInput {
  tableId?: string;
  search?: string;
  deletedFrom?: Date;
  deletedTo?: Date;
  page: number;
  pageSize: number;
}

interface TrashIdentityRow {
  resourceType: TrashResourceType;
  id: string;
  deletedAt: Date;
}

@Injectable()
export class TrashRepository {
  constructor(private readonly prisma: PrismaService) {}

  transaction<T>(operation: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(operation, { isolationLevel: "ReadCommitted" });
  }

  get client(): PrismaService { return this.prisma; }

  async list(
    resourceType: TrashResourceType,
    input: TrashListInput,
    client: DatabaseClient = this.prisma,
  ): Promise<{ rows: unknown[]; total: number }> {
    const deletedAt = {
      not: null,
      ...(input.deletedFrom || input.deletedTo ? {
        gte: input.deletedFrom,
        lte: input.deletedTo,
      } : {}),
    } as Prisma.DateTimeNullableFilter;
    const skip = (input.page - 1) * input.pageSize;
    const search = input.search?.trim();
    const contains = search ? { contains: search, mode: "insensitive" as const } : undefined;
    if (resourceType === "table") {
      const where: Prisma.DataTableWhereInput = { deletedAt, ...(input.tableId ? { id: input.tableId } : {}), ...(contains ? { name: contains } : {}) };
      const [rows, total] = await Promise.all([
        client.dataTable.findMany({ where, orderBy: [{ deletedAt: "desc" }, { id: "desc" }], skip, take: input.pageSize, select: { id: true, name: true, description: true, position: true, createdAt: true, updatedAt: true, deletedAt: true } }),
        client.dataTable.count({ where }),
      ]);
      return { rows, total };
    }
    if (resourceType === "field") {
      const where: Prisma.DataFieldWhereInput = { deletedAt, ...(input.tableId ? { tableId: input.tableId } : {}), ...(contains ? { OR: [{ name: contains }, { table: { name: contains } }] } : {}) };
      const [rows, total] = await Promise.all([
        client.dataField.findMany({ where, orderBy: [{ deletedAt: "desc" }, { id: "desc" }], skip, take: input.pageSize, include: { table: { select: { id: true, name: true } } } }),
        client.dataField.count({ where }),
      ]);
      return { rows, total };
    }
    if (resourceType === "view") {
      const where: Prisma.ViewWhereInput = { deletedAt, ...(input.tableId ? { tableId: input.tableId } : {}), ...(contains ? { OR: [{ name: contains }, { table: { name: contains } }] } : {}) };
      const [rows, total] = await Promise.all([
        client.view.findMany({ where, orderBy: [{ deletedAt: "desc" }, { id: "desc" }], skip, take: input.pageSize, include: { table: { select: { id: true, name: true } }, filters: true, sorts: true, groups: true } }),
        client.view.count({ where }),
      ]);
      return { rows, total };
    }
    if (resourceType === "attachment") {
      const where: Prisma.AttachmentWhereInput = {
        OR: [{ deletedAt }, { recordAttachments: { some: { deletedAt } } }],
        ...(input.tableId ? { recordAttachments: { some: { deletedAt, record: { tableId: input.tableId } } } } : {}),
        ...(contains ? { originalName: contains } : {}),
      };
      const [rows, total] = await Promise.all([
        client.attachment.findMany({ where, orderBy: [{ deletedAt: "desc" }, { id: "desc" }], skip, take: input.pageSize, include: { recordAttachments: { where: { deletedAt: { not: null } }, orderBy: [{ deletedAt: "desc" }, { createdAt: "asc" }, { id: "asc" }], take: 1, include: { record: { include: { table: { select: { id: true, name: true } } } }, field: { select: { id: true, name: true, tableId: true } } } } } }),
        client.attachment.count({ where }),
      ]);
      return { rows, total };
    }

    const where: Prisma.RecordWhereInput = { deletedAt, ...(input.tableId ? { tableId: input.tableId } : {}) };
    if (!search) {
      const [rows, total] = await Promise.all([
        client.record.findMany({ where, orderBy: [{ deletedAt: "desc" }, { id: "desc" }], skip, take: input.pageSize, include: { table: { include: { primaryField: { include: { options: true } } } } } }),
        client.record.count({ where }),
      ]);
      return { rows, total };
    }
    const pattern = `%${search}%`;
    const tableClause = input.tableId ? Prisma.sql`AND r.table_id = ${input.tableId}::uuid` : Prisma.empty;
    const fromClause = input.deletedFrom ? Prisma.sql`AND r.deleted_at >= ${input.deletedFrom}` : Prisma.empty;
    const toClause = input.deletedTo ? Prisma.sql`AND r.deleted_at <= ${input.deletedTo}` : Prisma.empty;
    const ids = await client.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT r.id FROM records r
      JOIN data_tables t ON t.id = r.table_id
      LEFT JOIN data_fields pf ON pf.id = t.primary_field_id
      WHERE r.deleted_at IS NOT NULL ${tableClause} ${fromClause} ${toClause}
        AND (t.name ILIKE ${pattern} OR COALESCE(r.data ->> pf.id::text, '') ILIKE ${pattern})
      ORDER BY r.deleted_at DESC, r.id DESC LIMIT ${input.pageSize} OFFSET ${skip}
    `);
    const count = await client.$queryRaw<Array<{ count: bigint }>>(Prisma.sql`
      SELECT COUNT(*)::bigint AS count FROM records r
      JOIN data_tables t ON t.id = r.table_id
      LEFT JOIN data_fields pf ON pf.id = t.primary_field_id
      WHERE r.deleted_at IS NOT NULL ${tableClause} ${fromClause} ${toClause}
        AND (t.name ILIKE ${pattern} OR COALESCE(r.data ->> pf.id::text, '') ILIKE ${pattern})
    `);
    const records = await client.record.findMany({ where: { id: { in: ids.map((x) => x.id) } }, include: { table: { include: { primaryField: { include: { options: true } } } } } });
    const byId = new Map(records.map((record) => [record.id, record]));
    return { rows: ids.flatMap(({ id }) => byId.get(id) ? [byId.get(id)!] : []), total: Number(count[0]?.count ?? 0) };
  }

  async listAll(input: TrashListInput): Promise<{ rows: Array<{ resourceType: TrashResourceType; row: unknown }>; total: number; typeCounts: Partial<Record<TrashResourceType, number>> }> {
    const cte = this.allTrashCte(input);
    const fromClause = input.deletedFrom ? Prisma.sql`AND deleted_at >= ${input.deletedFrom}` : Prisma.empty;
    const toClause = input.deletedTo ? Prisma.sql`AND deleted_at <= ${input.deletedTo}` : Prisma.empty;
    const offset = (input.page - 1) * input.pageSize;
    const [identities, counts] = await Promise.all([
      this.prisma.$queryRaw<TrashIdentityRow[]>(Prisma.sql`
        WITH trash AS (${cte})
        SELECT resource_type AS "resourceType", id, deleted_at AS "deletedAt"
        FROM trash
        WHERE TRUE ${fromClause} ${toClause}
        ORDER BY deleted_at DESC, id DESC, resource_type ASC
        LIMIT ${input.pageSize} OFFSET ${offset}
      `),
      this.prisma.$queryRaw<Array<{ resourceType: TrashResourceType; count: bigint }>>(Prisma.sql`
        WITH trash AS (${cte})
        SELECT resource_type AS "resourceType", COUNT(*)::bigint AS count
        FROM trash
        WHERE TRUE ${fromClause} ${toClause}
        GROUP BY resource_type
      `),
    ]);
    const idsByType = new Map<TrashResourceType, string[]>();
    for (const identity of identities) idsByType.set(identity.resourceType, [...(idsByType.get(identity.resourceType) ?? []), identity.id]);
    const [tables, fields, records, views, attachments] = await Promise.all([
      this.prisma.dataTable.findMany({ where: { id: { in: idsByType.get("table") ?? [] } } }),
      this.prisma.dataField.findMany({ where: { id: { in: idsByType.get("field") ?? [] } }, include: { table: { select: { id: true, name: true } } } }),
      this.prisma.record.findMany({ where: { id: { in: idsByType.get("record") ?? [] } }, include: { table: { include: { primaryField: { include: { options: true } } } } } }),
      this.prisma.view.findMany({ where: { id: { in: idsByType.get("view") ?? [] } }, include: { table: { select: { id: true, name: true } } } }),
      this.prisma.attachment.findMany({ where: { id: { in: idsByType.get("attachment") ?? [] } }, include: { recordAttachments: { where: { deletedAt: { not: null } }, orderBy: [{ deletedAt: "desc" }, { createdAt: "asc" }, { id: "asc" }], take: 1, include: { record: { include: { table: { select: { id: true, name: true } } } }, field: { select: { id: true, name: true, tableId: true } } } } } }),
    ]);
    const rows = new Map<string, unknown>();
    for (const [resourceType, values] of [["table", tables], ["field", fields], ["record", records], ["view", views], ["attachment", attachments]] as const) {
      for (const row of values) rows.set(`${resourceType}:${row.id}`, row);
    }
    const typeCounts = Object.fromEntries(counts.map((entry) => [entry.resourceType, Number(entry.count)])) as Partial<Record<TrashResourceType, number>>;
    return {
      rows: identities.flatMap((identity) => {
        const row = rows.get(`${identity.resourceType}:${identity.id}`);
        return row ? [{ resourceType: identity.resourceType, row }] : [];
      }),
      total: counts.reduce((sum, entry) => sum + Number(entry.count), 0),
      typeCounts,
    };
  }

  findDeletedTable(id: string, client: DatabaseClient = this.prisma) { return client.dataTable.findUnique({ where: { id }, include: { fields: { include: { options: true } }, views: { include: { filters: true, sorts: true, groups: true } } } }); }
  findDeletedField(id: string, client: DatabaseClient = this.prisma) { return client.dataField.findUnique({ where: { id }, include: { table: true, options: true } }); }
  findDeletedRecord(id: string, client: DatabaseClient = this.prisma) { return client.record.findUnique({ where: { id }, include: { table: { include: { primaryField: { include: { options: true } } } }, sourceRelations: true, targetRelations: true, attachments: { include: { attachment: true, field: true } } } }); }
  findDeletedView(id: string, client: DatabaseClient = this.prisma) { return client.view.findUnique({ where: { id }, include: { table: true, filters: true, sorts: true, groups: true } }); }
  findAttachment(id: string, client: DatabaseClient = this.prisma) { return client.attachment.findUnique({ where: { id }, include: { recordAttachments: { orderBy: [{ deletedAt: "desc" }, { createdAt: "asc" }, { id: "asc" }], include: { record: { include: { table: true } }, field: { include: { table: true } } } } } }); }

  activeTableNameConflict(name: string, excludeId: string, client: DatabaseClient = this.prisma) { return client.dataTable.findFirst({ where: { deletedAt: null, id: { not: excludeId }, name: { equals: name, mode: "insensitive" } }, select: { id: true, name: true } }); }
  activeFieldNameConflict(tableId: string, name: string, excludeId: string, client: DatabaseClient = this.prisma) { return client.dataField.findFirst({ where: { tableId, deletedAt: null, id: { not: excludeId }, name: { equals: name, mode: "insensitive" } }, select: { id: true, name: true } }); }
  activeViewNameConflict(tableId: string, name: string, excludeId: string, client: DatabaseClient = this.prisma) { return client.view.findFirst({ where: { tableId, deletedAt: null, id: { not: excludeId }, name: { equals: name, mode: "insensitive" } }, select: { id: true, name: true } }); }
  activeTable(id: string, client: DatabaseClient = this.prisma) { return client.dataTable.findFirst({ where: { id, deletedAt: null } }); }
  activeField(id: string, client: DatabaseClient = this.prisma) { return client.dataField.findFirst({ where: { id, deletedAt: null, table: { deletedAt: null } }, include: { table: true, options: true } }); }
  activeRecords(tableId: string, client: DatabaseClient = this.prisma) { return client.record.findMany({ where: { tableId, deletedAt: null }, include: { table: true } }); }
  countAnyRecords(tableId: string, client: DatabaseClient = this.prisma) { return client.record.count({ where: { tableId } }); }
  countActiveRecords(tableId: string, client: DatabaseClient = this.prisma) { return client.record.count({ where: { tableId, deletedAt: null } }); }
  activeRelationDependencies(tableId: string, client: DatabaseClient = this.prisma) { return client.dataField.findMany({ where: { fieldType: "relation", deletedAt: null, table: { deletedAt: null } }, select: { id: true, tableId: true, config: true } }).then((fields) => fields.filter((field) => this.objectValue(field.config, "targetTableId") === tableId)); }
  inboundActiveRelations(recordId: string, client: DatabaseClient = this.prisma) { return client.recordRelation.findMany({ where: { targetRecordId: recordId, deletedAt: null, sourceField: { deletedAt: null, table: { deletedAt: null } }, sourceRecord: { deletedAt: null, table: { deletedAt: null } } }, select: { sourceFieldId: true, sourceRecord: { select: { tableId: true } } } }); }
  relationEdges(recordId: string, client: DatabaseClient = this.prisma) { return client.recordRelation.findMany({ where: { sourceRecordId: recordId }, select: { id: true, targetRecordId: true, sourceFieldId: true } }); }
  fieldDependencies(fieldId: string, client: DatabaseClient = this.prisma) { return Promise.all([
    client.viewFilter.findMany({ where: { fieldId }, select: { viewId: true } }),
    client.viewSort.findMany({ where: { fieldId }, select: { viewId: true } }),
    client.viewGroup.findMany({ where: { fieldId }, select: { viewId: true } }),
    client.dataField.findMany({ where: { deletedAt: null, id: { not: fieldId } }, select: { id: true, tableId: true, fieldType: true, config: true } }),
  ]); }

  async lockResource(resourceType: TrashResourceType, id: string, client: Prisma.TransactionClient): Promise<void> {
    if (resourceType === "table") await client.$queryRaw`SELECT id FROM data_tables WHERE id = ${id}::uuid FOR UPDATE`;
    if (resourceType === "field") await client.$queryRaw`SELECT id FROM data_fields WHERE id = ${id}::uuid FOR UPDATE`;
    if (resourceType === "record") await client.$queryRaw`SELECT id FROM records WHERE id = ${id}::uuid FOR UPDATE`;
    if (resourceType === "view") await client.$queryRaw`SELECT id FROM views WHERE id = ${id}::uuid FOR UPDATE`;
    if (resourceType === "attachment") await client.$queryRaw`SELECT id FROM attachments WHERE id = ${id}::uuid FOR UPDATE`;
  }

  async lockRecord(id: string, client: Prisma.TransactionClient): Promise<void> {
    await client.$queryRaw`SELECT id FROM records WHERE id = ${id}::uuid FOR UPDATE`;
  }

  private allTrashCte(input: TrashListInput): Prisma.Sql {
    const search = input.search?.trim();
    const pattern = search ? `%${search}%` : undefined;
    const tableTable = input.tableId ? Prisma.sql`AND t.id = ${input.tableId}::uuid` : Prisma.empty;
    const fieldTable = input.tableId ? Prisma.sql`AND f.table_id = ${input.tableId}::uuid` : Prisma.empty;
    const recordTable = input.tableId ? Prisma.sql`AND r.table_id = ${input.tableId}::uuid` : Prisma.empty;
    const viewTable = input.tableId ? Prisma.sql`AND v.table_id = ${input.tableId}::uuid` : Prisma.empty;
    const attachmentTable = input.tableId ? Prisma.sql`AND EXISTS (
      SELECT 1 FROM record_attachments scoped_link
      JOIN records scoped_record ON scoped_record.id = scoped_link.record_id
      WHERE scoped_link.attachment_id = a.id
        AND scoped_link.deleted_at IS NOT NULL
        AND scoped_record.table_id = ${input.tableId}::uuid
    )` : Prisma.empty;
    const tableSearch = pattern ? Prisma.sql`AND t.name ILIKE ${pattern}` : Prisma.empty;
    const fieldSearch = pattern ? Prisma.sql`AND (f.name ILIKE ${pattern} OR t.name ILIKE ${pattern})` : Prisma.empty;
    const recordSearch = pattern ? Prisma.sql`AND (t.name ILIKE ${pattern} OR COALESCE(r.data ->> pf.id::text, '') ILIKE ${pattern})` : Prisma.empty;
    const viewSearch = pattern ? Prisma.sql`AND (v.name ILIKE ${pattern} OR t.name ILIKE ${pattern})` : Prisma.empty;
    const attachmentSearch = pattern ? Prisma.sql`AND a.original_name ILIKE ${pattern}` : Prisma.empty;
    return Prisma.sql`
      SELECT 'table'::text AS resource_type, t.id, t.deleted_at
      FROM data_tables t
      WHERE t.deleted_at IS NOT NULL ${tableTable} ${tableSearch}
      UNION ALL
      SELECT 'field'::text, f.id, f.deleted_at
      FROM data_fields f JOIN data_tables t ON t.id = f.table_id
      WHERE f.deleted_at IS NOT NULL ${fieldTable} ${fieldSearch}
      UNION ALL
      SELECT 'record'::text, r.id, r.deleted_at
      FROM records r
      JOIN data_tables t ON t.id = r.table_id
      LEFT JOIN data_fields pf ON pf.id = t.primary_field_id
      WHERE r.deleted_at IS NOT NULL ${recordTable} ${recordSearch}
      UNION ALL
      SELECT 'view'::text, v.id, v.deleted_at
      FROM views v JOIN data_tables t ON t.id = v.table_id
      WHERE v.deleted_at IS NOT NULL ${viewTable} ${viewSearch}
      UNION ALL
      SELECT 'attachment'::text, a.id, COALESCE(a.deleted_at, MIN(ra.deleted_at) FILTER (WHERE ra.deleted_at IS NOT NULL)) AS deleted_at
      FROM attachments a
      LEFT JOIN record_attachments ra ON ra.attachment_id = a.id
      WHERE (a.deleted_at IS NOT NULL OR ra.deleted_at IS NOT NULL) ${attachmentTable} ${attachmentSearch}
      GROUP BY a.id
    `;
  }

  private objectValue(value: unknown, key: string): unknown { return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>)[key] : undefined; }
}
