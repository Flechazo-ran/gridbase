import { Injectable } from "@nestjs/common";

import type { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../database/prisma.service";

type DatabaseClient = Prisma.TransactionClient | PrismaService;

const tableSummaryInclude = {
  primaryField: { select: { id: true, name: true, fieldType: true } },
  _count: { select: { fields: { where: { deletedAt: null } } } },
} satisfies Prisma.DataTableInclude;

export type TableWithSummary = Prisma.DataTableGetPayload<{
  include: typeof tableSummaryInclude;
}>;

@Injectable()
export class TablesRepository {
  constructor(private readonly prisma: PrismaService) {}

  transaction<T>(
    operation: (transaction: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return this.prisma.$transaction(operation, { isolationLevel: "Serializable" });
  }

  listActive(client: DatabaseClient = this.prisma): Promise<TableWithSummary[]> {
    return client.dataTable.findMany({
      // A table is usable in the workspace only after its primary field exists
      // and remains active. This prevents incomplete legacy/test fixtures from
      // making the entire table list fail to serialize.
      where: {
        deletedAt: null,
        primaryField: { is: { deletedAt: null } },
      },
      include: tableSummaryInclude,
      orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    });
  }

  findActiveById(
    tableId: string,
    client: DatabaseClient = this.prisma,
  ): Promise<TableWithSummary | null> {
    return client.dataTable.findFirst({
      where: { id: tableId, deletedAt: null },
      include: tableSummaryInclude,
    });
  }

  findActiveBySlug(
    slug: string,
    client: DatabaseClient = this.prisma,
  ): Promise<TableWithSummary | null> {
    return client.dataTable.findFirst({
      where: { slug, deletedAt: null },
      include: tableSummaryInclude,
    });
  }

  async slugExists(slug: string, client: DatabaseClient): Promise<boolean> {
    return Boolean(await client.dataTable.findFirst({ where: { slug }, select: { id: true } }));
  }

  findActiveField(
    fieldId: string,
    client: DatabaseClient = this.prisma,
  ) {
    return client.dataField.findFirst({
      where: { id: fieldId, deletedAt: null, table: { deletedAt: null } },
    });
  }

  async nextActivePosition(client: DatabaseClient): Promise<number> {
    const aggregate = await client.dataTable.aggregate({
      where: { deletedAt: null },
      _max: { position: true },
    });
    return aggregate._max.position === null ? 0 : aggregate._max.position + 1;
  }

  create(
    data: Prisma.DataTableUncheckedCreateInput,
    client: DatabaseClient,
  ) {
    return client.dataTable.create({ data });
  }

  createDefaultField(tableId: string, client: DatabaseClient) {
    return client.dataField.create({
      data: {
        tableId,
        name: "名称",
        fieldType: "text",
        position: 0,
        required: false,
        readonly: false,
        uniqueValue: false,
        config: {},
      },
    });
  }

  createDefaultView(
    tableId: string,
    createdById: string,
    client: DatabaseClient,
  ) {
    return client.view.create({
      data: {
        tableId,
        name: "全部记录",
        type: "grid",
        position: 0,
        config: {
          filterConjunction: "all",
          hiddenFieldIds: [],
          fieldOrder: [],
          columnWidths: {},
          frozenFieldIds: [],
        },
        createdById,
      },
    });
  }

  update(
    tableId: string,
    data: Prisma.DataTableUpdateInput,
    client: DatabaseClient = this.prisma,
  ) {
    return client.dataTable.update({ where: { id: tableId }, data });
  }

  async updatePositions(
    tableIds: string[],
    client: DatabaseClient,
  ): Promise<void> {
    for (const [position, tableId] of tableIds.entries()) {
      await client.dataTable.update({
        where: { id: tableId },
        data: { position },
      });
    }
  }

  async findIncomingRelationDependencies(tableId: string, client: DatabaseClient = this.prisma) {
    return client.dataField.findMany({
      where: {
        fieldType: "relation",
        deletedAt: null,
        table: { deletedAt: null },
      },
      select: { id: true, tableId: true, config: true },
    }).then((fields) => fields.filter((field) => {
      if (typeof field.config !== "object" || field.config === null || Array.isArray(field.config)) return false;
      return (field.config as Record<string, unknown>).targetTableId === tableId && field.tableId !== tableId;
    }));
  }
}
