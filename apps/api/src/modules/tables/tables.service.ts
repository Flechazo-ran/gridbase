import { HttpStatus, Injectable } from "@nestjs/common";

import {
  isFieldType,
  isPrimaryFieldAllowedType,
  type TablePermission,
} from "@internal-multitable/shared";

import { ApiException } from "../../common/api.exception";
import type { Prisma } from "../../generated/prisma/client";
import { AuditWriter } from "../audit/audit-writer.service";
import type { AuthUserDto } from "../auth/auth.types";
import { PermissionService } from "../permissions/permissions.service";
import type { AdminActionContext } from "../users/users.service";
import type { CreateTableDto } from "./dto/create-table.dto";
import type { TableResponseDto } from "./dto/table-response.dto";
import type { UpdateTableDto } from "./dto/update-table.dto";
import {
  TablesRepository,
  type TableWithSummary,
} from "./tables.repository";

function slugBase(name: string): string {
  const ascii = name
    .normalize("NFKD")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  return ascii || "table";
}

function hasPrismaCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === code
  );
}

@Injectable()
export class TablesService {
  constructor(
    private readonly repository: TablesRepository,
    private readonly permissionService: PermissionService,
    private readonly auditWriter: AuditWriter,
  ) {}

  async list(user: AuthUserDto): Promise<TableResponseDto[]> {
    const tables = await this.repository.listActive();
    if (user.isAdmin) {
      return tables.map((table) => this.toResponse(table, "manage"));
    }

    const resolved = await Promise.all(
      tables.map(async (table) => ({
        table,
        permission: await this.permissionService.getEffectivePermission(
          user.id,
          table.id,
        ),
      })),
    );
    return resolved
      .filter(
        (entry): entry is typeof entry & {
          permission: TablePermission;
        } =>
          entry.permission === "view" ||
          entry.permission === "edit" ||
          entry.permission === "manage",
      )
      .map(({ table, permission }) => this.toResponse(table, permission));
  }

  async get(tableId: string, user: AuthUserDto): Promise<TableResponseDto> {
    const table = await this.requireTable(tableId);
    if (!user.isAdmin) {
      await this.permissionService.requireView(user.id, tableId);
    }
    return this.toResponse(table, user.isAdmin ? "manage" : await this.readPermission(user.id, tableId));
  }

  async getBySlug(slug: string, user: AuthUserDto): Promise<TableResponseDto> {
    const table = await this.repository.findActiveBySlug(slug);
    if (!table) {
      throw new ApiException(HttpStatus.NOT_FOUND, "TABLE_NOT_FOUND", "数据表不存在或已删除");
    }
    if (!user.isAdmin) await this.permissionService.requireView(user.id, table.id);
    return this.toResponse(table, user.isAdmin ? "manage" : await this.readPermission(user.id, table.id));
  }

  async create(
    input: CreateTableDto,
    context: AdminActionContext,
  ): Promise<TableResponseDto> {
    try {
      return await this.repository.transaction(async (transaction) => {
        const position = await this.repository.nextActivePosition(transaction);
        const base = slugBase(input.name);
        let slug = base;
        let suffix = 2;
        while (await this.repository.slugExists(slug, transaction)) slug = `${base}-${suffix++}`;
        const table = await this.repository.create(
          {
            slug,
            name: input.name,
            description: input.description ?? null,
            position,
            createdById: context.actorUserId,
          },
          transaction,
        );
        const primaryField = await this.repository.createDefaultField(
          table.id,
          transaction,
        );
        await this.repository.update(
          table.id,
          { primaryField: { connect: { id: primaryField.id } } },
          transaction,
        );
        await this.repository.createDefaultView(
          table.id,
          context.actorUserId,
          transaction,
        );
        await this.auditWriter.write(
          {
            action: "CREATE",
            actorUserId: context.actorUserId,
            afterData: {
              id: table.id,
              name: table.name,
              description: table.description,
              position,
              primaryFieldId: primaryField.id,
              defaultField: {
                id: primaryField.id,
                name: primaryField.name,
                fieldType: primaryField.fieldType,
              },
            },
            ipAddress: context.ipAddress,
            metadata: {
              entityType: "data_table",
              eventType: "TABLE_CREATED",
              tableId: table.id,
            },
            tableId: table.id,
          },
          transaction,
        );
        return this.toResponse(
          await this.requireTable(table.id, transaction),
          "manage",
        );
      });
    } catch (error: unknown) {
      if (hasPrismaCode(error, "P2002")) throw this.tableNameExists();
      throw error;
    }
  }

  async update(
    tableId: string,
    input: UpdateTableDto,
    context: AdminActionContext,
  ): Promise<TableResponseDto> {
    try {
      return await this.repository.transaction(async (transaction) => {
        const existing = await this.requireTable(tableId, transaction);
        await this.repository.update(
          tableId,
          {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.description !== undefined
              ? { description: input.description }
              : {}),
          },
          transaction,
        );
        const updated = await this.requireTable(tableId, transaction);
        await this.auditWriter.write(
          {
            action: "UPDATE",
            actorUserId: context.actorUserId,
            beforeData: this.auditTable(existing),
            afterData: this.auditTable(updated),
            ipAddress: context.ipAddress,
            metadata: {
              entityType: "data_table",
              eventType: "TABLE_UPDATED",
              tableId,
            },
            tableId,
          },
          transaction,
        );
        return this.toResponse(updated, "manage");
      });
    } catch (error: unknown) {
      if (hasPrismaCode(error, "P2002")) throw this.tableNameExists();
      throw error;
    }
  }

  async remove(
    tableId: string,
    context: AdminActionContext,
  ): Promise<{ success: true }> {
    await this.repository.transaction(async (transaction) => {
      const existing = await this.requireTable(tableId, transaction);
      const dependencies = await this.repository.findIncomingRelationDependencies(tableId, transaction);
      if (dependencies.length > 0) {
        throw new ApiException(HttpStatus.CONFLICT, "TABLE_IN_USE", "数据表仍被关联字段使用", {
          dependencyType: "relation_target",
          relationFieldIds: dependencies.map((dependency) => dependency.id),
          sourceTableIds: dependencies.map((dependency) => dependency.tableId),
        });
      }
      await this.repository.update(tableId, { deletedAt: new Date() }, transaction);
      await this.auditWriter.write(
        {
          action: "DELETE",
          actorUserId: context.actorUserId,
          beforeData: this.auditTable(existing),
          afterData: { id: tableId, deleted: true },
          ipAddress: context.ipAddress,
          metadata: {
            entityType: "data_table",
            eventType: "TABLE_DELETED",
            tableId,
          },
          tableId,
        },
        transaction,
      );
    });
    return { success: true };
  }

  async reorder(
    tableIds: string[],
    context: AdminActionContext,
  ): Promise<TableResponseDto[]> {
    return this.repository.transaction(async (transaction) => {
      const tables = await this.repository.listActive(transaction);
      this.validateCompleteOrder(
        tableIds,
        tables.map((table) => table.id),
      );
      const beforeOrder = tables.map((table) => table.id);
      await this.repository.updatePositions(tableIds, transaction);
      await this.auditWriter.write(
        {
          action: "UPDATE",
          actorUserId: context.actorUserId,
          beforeData: { tableIds: beforeOrder },
          afterData: { tableIds },
          ipAddress: context.ipAddress,
          metadata: {
            entityType: "data_table",
            eventType: "TABLES_REORDERED",
            beforeOrder,
            afterOrder: tableIds,
          },
        },
        transaction,
      );
      return (await this.repository.listActive(transaction)).map((table) =>
        this.toResponse(table, "manage"),
      );
    });
  }

  async setPrimaryField(
    tableId: string,
    fieldId: string,
    context: AdminActionContext,
  ): Promise<TableResponseDto> {
    return this.repository.transaction(async (transaction) => {
      const table = await this.requireTable(tableId, transaction);
      const field = await this.repository.findActiveField(fieldId, transaction);
      if (!field) {
        throw new ApiException(
          HttpStatus.NOT_FOUND,
          "FIELD_NOT_FOUND",
          "字段不存在或已删除",
        );
      }
      if (field.tableId !== tableId) {
        throw new ApiException(
          HttpStatus.BAD_REQUEST,
          "FIELD_NOT_IN_TABLE",
          "字段不属于该数据表",
        );
      }
      if (!isPrimaryFieldAllowedType(field.fieldType)) {
        throw new ApiException(
          HttpStatus.BAD_REQUEST,
          "INVALID_PRIMARY_FIELD_TYPE",
          "该字段类型不能作为主字段",
        );
      }
      await this.repository.update(
        tableId,
        { primaryField: { connect: { id: fieldId } } },
        transaction,
      );
      await this.auditWriter.write(
        {
          action: "UPDATE",
          actorUserId: context.actorUserId,
          beforeData: { primaryFieldId: table.primaryFieldId },
          afterData: { primaryFieldId: fieldId },
          ipAddress: context.ipAddress,
          metadata: {
            entityType: "data_table",
            eventType: "PRIMARY_FIELD_CHANGED",
            tableId,
          },
          tableId,
        },
        transaction,
      );
      return this.toResponse(
        await this.requireTable(tableId, transaction),
        "manage",
      );
    });
  }

  private async readPermission(
    userId: string,
    tableId: string,
  ): Promise<"view" | "edit" | "manage"> {
    const permission = await this.permissionService.getEffectivePermission(
      userId,
      tableId,
    );
    if (
      permission !== "view" &&
      permission !== "edit" &&
      permission !== "manage"
    ) {
      throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "没有访问该数据表的权限");
    }
    return permission;
  }

  private async requireTable(
    tableId: string,
    transaction?: Prisma.TransactionClient,
  ): Promise<TableWithSummary> {
    const table = await this.repository.findActiveById(tableId, transaction);
    if (!table) {
      throw new ApiException(
        HttpStatus.NOT_FOUND,
        "TABLE_NOT_FOUND",
        "数据表不存在或已删除",
      );
    }
    return table;
  }

  private toResponse(
    table: TableWithSummary,
    effectivePermission: "view" | "edit" | "manage",
  ): TableResponseDto {
    if (!table.primaryFieldId || !table.primaryField) {
      throw new ApiException(
        HttpStatus.INTERNAL_SERVER_ERROR,
        "INVALID_TABLE_STATE",
        "数据表缺少有效主字段",
      );
    }
    if (!isFieldType(table.primaryField.fieldType)) {
      throw new ApiException(
        HttpStatus.INTERNAL_SERVER_ERROR,
        "INVALID_FIELD_TYPE",
        "字段类型数据不合法",
      );
    }
    return {
      id: table.id,
      slug: table.slug,
      name: table.name,
      description: table.description,
      position: table.position,
      primaryFieldId: table.primaryFieldId,
      primaryField: {
        id: table.primaryField.id,
        name: table.primaryField.name,
        fieldType: table.primaryField.fieldType,
      },
      fieldCount: table._count.fields,
      createdAt: table.createdAt,
      updatedAt: table.updatedAt,
      effectivePermission,
    };
  }

  private auditTable(table: TableWithSummary) {
    return {
      id: table.id,
      name: table.name,
      description: table.description,
      position: table.position,
      primaryFieldId: table.primaryFieldId,
    };
  }

  private validateCompleteOrder(inputIds: string[], activeIds: string[]): void {
    const input = new Set(inputIds);
    const active = new Set(activeIds);
    if (
      input.size !== inputIds.length ||
      inputIds.length !== activeIds.length ||
      inputIds.some((id) => !active.has(id))
    ) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        "INVALID_REORDER_PAYLOAD",
        "排序列表必须完整且不能包含重复、未知或已删除的数据表",
      );
    }
  }

  private tableNameExists(): ApiException {
    return new ApiException(
      HttpStatus.CONFLICT,
      "TABLE_NAME_ALREADY_EXISTS",
      "数据表名称已存在",
    );
  }
}
