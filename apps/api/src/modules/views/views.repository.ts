import { Injectable } from "@nestjs/common";

import type { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../database/prisma.service";

type DatabaseClient = Prisma.TransactionClient | PrismaService;

const viewDefinitionInclude = {
  filters: { orderBy: [{ position: "asc" as const }, { id: "asc" as const }] },
  sorts: { orderBy: [{ position: "asc" as const }, { id: "asc" as const }] },
  groups: { orderBy: [{ position: "asc" as const }, { id: "asc" as const }] },
} satisfies Prisma.ViewInclude;

export type ViewWithDefinition = Prisma.ViewGetPayload<{ include: typeof viewDefinitionInclude }>;

@Injectable()
export class ViewsRepository {
  constructor(private readonly prisma: PrismaService) {}

  transaction<T>(operation: (transaction: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(operation, { isolationLevel: "Serializable" });
  }

  findActiveTable(tableId: string, client: DatabaseClient = this.prisma) {
    return client.dataTable.findFirst({ where: { id: tableId, deletedAt: null }, select: { id: true, name: true } });
  }

  listActiveFields(tableId: string, client: DatabaseClient = this.prisma) {
    return client.dataField.findMany({
      where: { tableId, deletedAt: null, table: { deletedAt: null } },
      select: { id: true, tableId: true, fieldType: true, config: true, position: true, name: true },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    });
  }

  listActive(tableId: string, client: DatabaseClient = this.prisma): Promise<ViewWithDefinition[]> {
    return client.view.findMany({
      where: { tableId, deletedAt: null, table: { deletedAt: null } },
      include: viewDefinitionInclude,
      orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    });
  }

  findActive(viewId: string, client: DatabaseClient = this.prisma): Promise<ViewWithDefinition | null> {
    return client.view.findFirst({
      where: { id: viewId, deletedAt: null, table: { deletedAt: null } },
      include: viewDefinitionInclude,
    });
  }

  findPersonal(userId: string, tableId: string, client: DatabaseClient = this.prisma) {
    return client.personalView.findUnique({ where: { userId_tableId: { userId, tableId } } });
  }

  upsertPersonal(userId: string, tableId: string, definition: Prisma.InputJsonObject, client: DatabaseClient) {
    return client.personalView.upsert({
      where: { userId_tableId: { userId, tableId } },
      create: { userId, tableId, definition },
      update: { definition, updatedAt: new Date() },
    });
  }

  async deletePersonal(userId: string, tableId: string, client: DatabaseClient = this.prisma): Promise<void> {
    await client.personalView.deleteMany({ where: { userId, tableId } });
  }

  async nextActivePosition(tableId: string, client: DatabaseClient): Promise<number> {
    const value = await client.view.aggregate({ where: { tableId, deletedAt: null }, _max: { position: true } });
    return value._max.position === null ? 0 : value._max.position + 1;
  }

  create(
    data: Prisma.ViewUncheckedCreateInput,
    client: DatabaseClient,
  ): Promise<ViewWithDefinition> {
    return client.view.create({ data, include: viewDefinitionInclude });
  }

  update(viewId: string, data: Prisma.ViewUpdateInput, client: DatabaseClient): Promise<ViewWithDefinition> {
    return client.view.update({ where: { id: viewId }, data, include: viewDefinitionInclude });
  }

  async replaceDefinition(
    viewId: string,
    definition: { filters: Array<{ fieldId: string; operator: string; value?: Prisma.InputJsonValue }>; sorts: Array<{ fieldId: string; direction: string }>; groups: Array<{ fieldId: string; direction: string }> },
    client: Prisma.TransactionClient,
  ): Promise<void> {
    await client.viewFilter.deleteMany({ where: { viewId } });
    await client.viewSort.deleteMany({ where: { viewId } });
    await client.viewGroup.deleteMany({ where: { viewId } });
    if (definition.filters.length > 0) {
      await client.viewFilter.createMany({ data: definition.filters.map((filter, position) => ({ viewId, fieldId: filter.fieldId, operator: filter.operator, ...(filter.value === undefined ? {} : { value: filter.value }), position })) });
    }
    if (definition.sorts.length > 0) {
      await client.viewSort.createMany({ data: definition.sorts.map((sort, position) => ({ viewId, fieldId: sort.fieldId, direction: sort.direction, position })) });
    }
    if (definition.groups.length > 0) {
      await client.viewGroup.createMany({ data: definition.groups.map((group, position) => ({ viewId, fieldId: group.fieldId, direction: group.direction, position })) });
    }
  }

  async updatePositions(viewIds: string[], client: Prisma.TransactionClient): Promise<void> {
    for (const [position, id] of viewIds.entries()) {
      await client.view.update({ where: { id }, data: { position } });
    }
  }

}
