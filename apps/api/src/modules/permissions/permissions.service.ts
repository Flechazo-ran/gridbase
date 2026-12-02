import { HttpStatus, Injectable } from "@nestjs/common";

import {
  TABLE_PERMISSION_LEVELS,
  isTablePermission,
  type EffectiveTablePermission,
  type TablePermission,
} from "@internal-multitable/shared";

import { ApiException } from "../../common/api.exception";
import type { User } from "../../generated/prisma/client";
import { AuditWriter } from "../audit/audit-writer.service";
import type { AdminActionContext } from "../users/users.service";
import type {
  PermissionMatrixResponseDto,
  TablePermissionInputDto,
} from "./dto/permission.dto";
import {
  PermissionsRepository,
  type PermissionTable,
} from "./permissions.repository";

type RequiredPermission = TablePermission;

@Injectable()
export class PermissionService {
  constructor(
    private readonly repository: PermissionsRepository,
    private readonly auditWriter: AuditWriter,
  ) {}

  getPermissionLevel(permission: EffectiveTablePermission): number {
    const level = TABLE_PERMISSION_LEVELS[permission];
    if (level === undefined) {
      throw new ApiException(
        HttpStatus.INTERNAL_SERVER_ERROR,
        "INVALID_TABLE_PERMISSION",
        "权限数据不合法",
      );
    }
    return level;
  }

  async getEffectivePermission(
    userId: string,
    tableId: string,
  ): Promise<EffectiveTablePermission> {
    const [user, table] = await Promise.all([
      this.repository.findUser(userId),
      this.repository.findActiveTable(tableId),
    ]);
    if (!table || !user || user.status !== "active") {
      return "unauthorized";
    }
    if (user.isAdmin) {
      return "admin";
    }
    const stored = await this.repository.findStoredPermission(userId, tableId);
    if (!stored) {
      return "unauthorized";
    }
    if (!isTablePermission(stored.permission)) {
      throw new ApiException(
        HttpStatus.INTERNAL_SERVER_ERROR,
        "INVALID_TABLE_PERMISSION",
        "权限数据不合法",
      );
    }
    return stored.permission;
  }

  canViewTable(userId: string, tableId: string): Promise<boolean> {
    return this.can(userId, tableId, "view");
  }

  canEditTable(userId: string, tableId: string): Promise<boolean> {
    return this.can(userId, tableId, "edit");
  }

  canManageTable(userId: string, tableId: string): Promise<boolean> {
    return this.can(userId, tableId, "manage");
  }

  requireView(userId: string, tableId: string): Promise<void> {
    return this.require(userId, tableId, "view");
  }

  requireEdit(userId: string, tableId: string): Promise<void> {
    return this.require(userId, tableId, "edit");
  }

  requireManage(userId: string, tableId: string): Promise<void> {
    return this.require(userId, tableId, "manage");
  }

  async getPermissionMatrix(userId: string): Promise<PermissionMatrixResponseDto> {
    const [user, tables] = await Promise.all([
      this.repository.findUser(userId),
      this.repository.listActiveTables(),
    ]);
    const target = this.requireUser(user);
    if (target.isAdmin) {
      return { user: this.toTargetUser(target), implicitAdmin: true, permissions: [] };
    }

    const stored = await this.repository.listStoredPermissions(
      userId,
      tables.map((table) => table.id),
    );
    return {
      user: this.toTargetUser(target),
      implicitAdmin: false,
      permissions: this.toPermissionMatrix(tables, stored),
    };
  }

  async replacePermissions(
    userId: string,
    inputs: TablePermissionInputDto[],
    context: AdminActionContext,
  ): Promise<PermissionMatrixResponseDto> {
    const normalized = this.validateInputs(inputs);

    return this.repository.transaction(async (transaction) => {
      const target = this.requireUser(
        await this.repository.findUser(userId, transaction),
      );
      if (target.isAdmin) {
        throw new ApiException(
          HttpStatus.CONFLICT,
          "ADMIN_HAS_IMPLICIT_PERMISSIONS",
          "系统管理员默认拥有全部数据表权限，无需单独配置",
        );
      }

      const tables = await this.repository.listActiveTables(transaction);
      const tableIds = tables.map((table) => table.id);
      const activeIds = new Set(tableIds);
      if (normalized.some((permission) => !activeIds.has(permission.tableId))) {
        throw new ApiException(
          HttpStatus.NOT_FOUND,
          "TABLE_NOT_FOUND",
          "数据表不存在或已删除",
        );
      }

      const existing = await this.repository.listStoredPermissions(
        userId,
        tableIds,
        transaction,
      );
      const afterByTable = new Map(
        normalized.map((permission) => [permission.tableId, permission.permission]),
      );
      await this.repository.replaceStoredPermissions(
        userId,
        tableIds,
        normalized,
        transaction,
      );

      const before = this.toPermissionMatrix(tables, existing);
      const after = tables.map((table) => ({
        tableId: table.id,
        tableName: table.name,
        permission: afterByTable.get(table.id) ?? null,
      }));
      await this.auditWriter.write(
        {
          action: "UPDATE",
          actorUserId: context.actorUserId,
          beforeData: { permissions: before },
          afterData: { permissions: after },
          ipAddress: context.ipAddress,
          metadata: {
            entityType: "table_permissions",
            eventType: "TABLE_PERMISSIONS_UPDATED",
            targetUserId: userId,
          },
        },
        transaction,
      );

      return {
        user: this.toTargetUser(target),
        implicitAdmin: false,
        permissions: after,
      };
    });
  }

  private async can(
    userId: string,
    tableId: string,
    required: RequiredPermission,
  ): Promise<boolean> {
    const effective = await this.getEffectivePermission(userId, tableId);
    return this.getPermissionLevel(effective) >= this.getPermissionLevel(required);
  }

  private async require(
    userId: string,
    tableId: string,
    required: RequiredPermission,
  ): Promise<void> {
    if (!(await this.can(userId, tableId, required))) {
      throw new ApiException(
        HttpStatus.FORBIDDEN,
        "FORBIDDEN",
        "没有访问该数据表的权限",
      );
    }
  }

  private validateInputs(
    inputs: TablePermissionInputDto[],
  ): Array<{ tableId: string; permission: TablePermission }> {
    const seen = new Set<string>();
    return inputs.map((input) => {
      if (seen.has(input.tableId)) {
        throw new ApiException(
          HttpStatus.BAD_REQUEST,
          "DUPLICATE_TABLE_ID",
          "权限列表包含重复的数据表",
        );
      }
      seen.add(input.tableId);
      if (!isTablePermission(input.permission)) {
        throw new ApiException(
          HttpStatus.BAD_REQUEST,
          "INVALID_TABLE_PERMISSION",
          "数据表权限值不合法",
        );
      }
      return { tableId: input.tableId, permission: input.permission };
    });
  }

  private requireUser(user: User | null): User {
    if (!user) {
      throw new ApiException(
        HttpStatus.NOT_FOUND,
        "USER_NOT_FOUND",
        "用户不存在",
      );
    }
    return user;
  }

  private toTargetUser(user: User) {
    return {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      isAdmin: user.isAdmin,
    };
  }

  private toPermissionMatrix(
    tables: PermissionTable[],
    stored: Array<{ tableId: string; permission: string }>,
  ) {
    const permissionByTable = new Map(
      stored.map((permission) => [permission.tableId, permission.permission]),
    );
    return tables.map((table) => {
      const permission = permissionByTable.get(table.id) ?? null;
      if (permission !== null && !isTablePermission(permission)) {
        throw new ApiException(
          HttpStatus.INTERNAL_SERVER_ERROR,
          "INVALID_TABLE_PERMISSION",
          "权限数据不合法",
        );
      }
      return { tableId: table.id, tableName: table.name, permission };
    });
  }
}
