import { Injectable } from "@nestjs/common";

import type { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../database/prisma.service";
import { pruneViewLayoutConfig } from "../views/view-config.validator";

type DatabaseClient = Prisma.TransactionClient | PrismaService;

const fieldDetailsInclude = {
  table: { select: { id: true, name: true, primaryFieldId: true, deletedAt: true } },
  options: {
    orderBy: [{ position: "asc" as const }, { createdAt: "asc" as const }, { id: "asc" as const }],
  },
} satisfies Prisma.DataFieldInclude;

const optionDetailsInclude = {
  field: {
    include: {
      table: { select: { id: true, primaryFieldId: true, deletedAt: true } },
    },
  },
} satisfies Prisma.FieldOptionInclude;

export type FieldWithDetails = Prisma.DataFieldGetPayload<{
  include: typeof fieldDetailsInclude;
}>;

export type OptionWithDetails = Prisma.FieldOptionGetPayload<{
  include: typeof optionDetailsInclude;
}>;

@Injectable()
export class FieldsRepository {
  constructor(private readonly prisma: PrismaService) {}

  transaction<T>(
    operation: (transaction: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return this.prisma.$transaction(operation, { isolationLevel: "Serializable" });
  }

  findActiveTable(tableId: string, client: DatabaseClient = this.prisma) {
    return client.dataTable.findFirst({ where: { id: tableId, deletedAt: null } });
  }

  listActiveFieldsByTableName(
    tableName: string,
    client: DatabaseClient = this.prisma,
  ): Promise<FieldWithDetails[]> {
    return client.dataField.findMany({
      where: { table: { name: tableName, deletedAt: null }, deletedAt: null },
      include: fieldDetailsInclude,
      orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    });
  }

  listActiveFields(
    tableId: string,
    client: DatabaseClient = this.prisma,
  ): Promise<FieldWithDetails[]> {
    return client.dataField.findMany({
      where: { tableId, deletedAt: null, table: { deletedAt: null } },
      include: fieldDetailsInclude,
      orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    });
  }

  findActiveField(
    fieldId: string,
    client: DatabaseClient = this.prisma,
  ): Promise<FieldWithDetails | null> {
    return client.dataField.findFirst({
      where: { id: fieldId, deletedAt: null, table: { deletedAt: null } },
      include: fieldDetailsInclude,
    });
  }

  listActiveComputedFields(
    client: DatabaseClient = this.prisma,
  ): Promise<FieldWithDetails[]> {
    return client.dataField.findMany({
      where: {
        fieldType: { in: ["lookup", "rollup"] },
        deletedAt: null,
        table: { deletedAt: null },
      },
      include: fieldDetailsInclude,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
  }

  async nextFieldPosition(tableId: string, client: DatabaseClient): Promise<number> {
    const aggregate = await client.dataField.aggregate({
      where: { tableId, deletedAt: null },
      _max: { position: true },
    });
    return aggregate._max.position === null ? 0 : aggregate._max.position + 1;
  }

  createField(data: Prisma.DataFieldUncheckedCreateInput, client: DatabaseClient) {
    return client.dataField.create({ data });
  }

  updateField(
    fieldId: string,
    data: Prisma.DataFieldUpdateInput,
    client: DatabaseClient,
  ) {
    return client.dataField.update({ where: { id: fieldId }, data });
  }

  async updateFieldPositions(
    fieldIds: string[],
    client: DatabaseClient,
  ): Promise<void> {
    for (const [position, fieldId] of fieldIds.entries()) {
      await client.dataField.update({ where: { id: fieldId }, data: { position } });
    }
  }

  async listViewDependencies(
    fieldId: string,
    client: DatabaseClient,
  ) {
    const [filters, sorts, groups] = await Promise.all([
      client.viewFilter.findMany({
        where: { fieldId, view: { deletedAt: null } },
        select: { viewId: true },
      }),
      client.viewSort.findMany({
        where: { fieldId, view: { deletedAt: null } },
        select: { viewId: true },
      }),
      client.viewGroup.findMany({
        where: { fieldId, view: { deletedAt: null } },
        select: { viewId: true },
      }),
    ]);
    return { filters, sorts, groups };
  }

  async pruneViewLayoutReferences(
    tableId: string,
    fieldId: string,
    client: Prisma.TransactionClient,
  ): Promise<void> {
    const views = await client.view.findMany({
      where: { tableId, deletedAt: null },
      select: { id: true, config: true },
    });
    for (const view of views) {
      await client.view.update({
        where: { id: view.id },
        data: { config: pruneViewLayoutConfig(view.config, fieldId) as unknown as Prisma.InputJsonObject },
      });
    }
  }

  async softDeleteActiveOptions(
    fieldId: string,
    deletedAt: Date,
    client: DatabaseClient,
  ): Promise<void> {
    await client.fieldOption.updateMany({
      where: { fieldId, deletedAt: null },
      data: { deletedAt },
    });
  }

  listActiveOptions(fieldId: string, client: DatabaseClient = this.prisma) {
    return client.fieldOption.findMany({
      where: { fieldId, deletedAt: null },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    });
  }

  listAllOptions(fieldId: string, client: DatabaseClient = this.prisma) {
    return client.fieldOption.findMany({
      where: { fieldId },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    });
  }

  listActiveRecordData(tableId: string, client: DatabaseClient = this.prisma) {
    return client.record.findMany({
      where: { tableId, deletedAt: null },
      select: { id: true, data: true },
    });
  }

  async countAttachmentConstraintViolations(
    fieldId: string,
    maxFiles: number,
    client: DatabaseClient,
  ): Promise<number> {
    const links = await client.recordAttachment.findMany({
      where: {
        fieldId,
        deletedAt: null,
        record: { deletedAt: null },
      },
      select: { recordId: true },
    });
    const counts = new Map<string, number>();
    for (const link of links) counts.set(link.recordId, (counts.get(link.recordId) ?? 0) + 1);
    return [...counts.values()].filter((count) => count > maxFiles).length;
  }

  countMissingRelationValues(fieldId: string, tableId: string, client: DatabaseClient): Promise<number> {
    return client.record.count({
      where: {
        tableId,
        deletedAt: null,
        sourceRelations: { none: { sourceFieldId: fieldId, deletedAt: null } },
      },
    });
  }

  countActiveRelationsForField(
    fieldId: string,
    client: DatabaseClient,
  ): Promise<number> {
    return client.recordRelation.count({
      where: { sourceFieldId: fieldId, deletedAt: null },
    });
  }

  countActiveAttachmentsForField(
    fieldId: string,
    client: DatabaseClient,
  ): Promise<number> {
    return client.recordAttachment.count({
      where: { fieldId, deletedAt: null },
    });
  }

  findActiveOption(
    optionId: string,
    client: DatabaseClient = this.prisma,
  ): Promise<OptionWithDetails | null> {
    return client.fieldOption.findFirst({
      where: {
        id: optionId,
        deletedAt: null,
        field: { deletedAt: null, table: { deletedAt: null } },
      },
      include: optionDetailsInclude,
    });
  }

  async nextOptionPosition(fieldId: string, client: DatabaseClient): Promise<number> {
    const aggregate = await client.fieldOption.aggregate({
      where: { fieldId, deletedAt: null },
      _max: { position: true },
    });
    return aggregate._max.position === null ? 0 : aggregate._max.position + 1;
  }

  createOption(data: Prisma.FieldOptionUncheckedCreateInput, client: DatabaseClient) {
    return client.fieldOption.create({ data });
  }

  updateOption(
    optionId: string,
    data: Prisma.FieldOptionUpdateInput,
    client: DatabaseClient,
  ) {
    return client.fieldOption.update({ where: { id: optionId }, data });
  }

  async updateOptionPositions(
    optionIds: string[],
    client: DatabaseClient,
  ): Promise<void> {
    for (const [position, optionId] of optionIds.entries()) {
      await client.fieldOption.update({
        where: { id: optionId },
        data: { position },
      });
    }
  }
}
