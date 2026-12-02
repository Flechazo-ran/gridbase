import { Injectable } from "@nestjs/common";

import type {
  DataTable,
  Prisma,
  TablePermission as StoredTablePermission,
  User,
} from "../../generated/prisma/client";
import { PrismaService } from "../../database/prisma.service";

type DatabaseClient = Prisma.TransactionClient | PrismaService;

export type PermissionTable = Pick<DataTable, "id" | "name" | "position">;

@Injectable()
export class PermissionsRepository {
  constructor(private readonly prisma: PrismaService) {}

  transaction<T>(
    operation: (transaction: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return this.prisma.$transaction(operation, { isolationLevel: "Serializable" });
  }

  findUser(
    userId: string,
    client: DatabaseClient = this.prisma,
  ): Promise<User | null> {
    return client.user.findFirst({ where: { id: userId, deletedAt: null } });
  }

  findActiveTable(
    tableId: string,
    client: DatabaseClient = this.prisma,
  ): Promise<PermissionTable | null> {
    return client.dataTable.findFirst({
      where: { id: tableId, deletedAt: null },
      select: { id: true, name: true, position: true },
    });
  }

  listActiveTables(
    client: DatabaseClient = this.prisma,
  ): Promise<PermissionTable[]> {
    return client.dataTable.findMany({
      where: { deletedAt: null },
      select: { id: true, name: true, position: true },
      orderBy: [{ position: "asc" }, { name: "asc" }],
    });
  }

  findStoredPermission(
    userId: string,
    tableId: string,
    client: DatabaseClient = this.prisma,
  ): Promise<StoredTablePermission | null> {
    return client.tablePermission.findUnique({
      where: { userId_tableId: { userId, tableId } },
    });
  }

  listStoredPermissions(
    userId: string,
    tableIds: string[],
    client: DatabaseClient = this.prisma,
  ): Promise<StoredTablePermission[]> {
    if (tableIds.length === 0) {
      return Promise.resolve([]);
    }
    return client.tablePermission.findMany({
      where: { userId, tableId: { in: tableIds } },
    });
  }

  async replaceStoredPermissions(
    userId: string,
    activeTableIds: string[],
    permissions: Array<{ tableId: string; permission: string }>,
    client: DatabaseClient,
  ): Promise<void> {
    if (activeTableIds.length > 0) {
      await client.tablePermission.deleteMany({
        where: { userId, tableId: { in: activeTableIds } },
      });
    }
    if (permissions.length > 0) {
      await client.tablePermission.createMany({
        data: permissions.map((permission) => ({ userId, ...permission })),
      });
    }
  }
}
