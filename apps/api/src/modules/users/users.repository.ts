import { Injectable } from "@nestjs/common";

import type { Prisma, User } from "../../generated/prisma/client";
import { PrismaService } from "../../database/prisma.service";

type DatabaseClient = Prisma.TransactionClient | PrismaService;

interface ListUsersFilter {
  search?: string;
  status?: "active" | "disabled";
}

@Injectable()
export class UsersRepository {
  constructor(private readonly prisma: PrismaService) {}

  transaction<T>(
    operation: (transaction: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return this.prisma.$transaction(operation, { isolationLevel: "Serializable" });
  }

  findById(
    userId: string,
    client: DatabaseClient = this.prisma,
  ): Promise<User | null> {
    return client.user.findFirst({ where: { id: userId, deletedAt: null } });
  }

  findByUsername(
    username: string,
    client: DatabaseClient = this.prisma,
  ): Promise<User | null> {
    return client.user.findFirst({
      where: {
        username: { equals: username, mode: "insensitive" },
        deletedAt: null,
      },
    });
  }

  list(filter: ListUsersFilter): Promise<User[]> {
    return this.prisma.user.findMany({
      where: {
        deletedAt: null,
        ...(filter.status ? { status: filter.status } : {}),
        ...(filter.search
          ? {
              OR: [
                { username: { contains: filter.search, mode: "insensitive" } },
                { displayName: { contains: filter.search, mode: "insensitive" } },
              ],
            }
          : {}),
      },
      orderBy: [{ isAdmin: "desc" }, { createdAt: "asc" }],
    });
  }

  create(
    data: Prisma.UserCreateInput,
    client: DatabaseClient = this.prisma,
  ): Promise<User> {
    return client.user.create({ data });
  }

  update(
    userId: string,
    data: Prisma.UserUpdateInput,
    client: DatabaseClient = this.prisma,
  ): Promise<User> {
    return client.user.update({ where: { id: userId }, data });
  }

  softDelete(
    userId: string,
    deletedAt: Date,
    client: DatabaseClient = this.prisma,
  ): Promise<User> {
    return client.user.update({
      where: { id: userId },
      data: { deletedAt, status: "disabled" },
    });
  }
}
