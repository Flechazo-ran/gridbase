import { HttpStatus, Injectable } from "@nestjs/common";

import { ApiException } from "../../common/api.exception";
import type { Prisma, User } from "../../generated/prisma/client";
import { AuditWriter } from "../audit/audit-writer.service";
import { AuthRepository } from "../auth/auth.repository";
import { hashPassword } from "../auth/auth.crypto";
import type { CreateUserDto } from "./dto/create-user.dto";
import type { ListUsersQueryDto } from "./dto/list-users-query.dto";
import type { UpdateUserDto } from "./dto/update-user.dto";
import {
  toSafeAuditUser,
  toUserResponse,
  type UserResponseDto,
} from "./dto/user-response.dto";
import { UsersRepository } from "./users.repository";

export interface AdminActionContext {
  actorUserId: string;
  ipAddress: string | null;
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
export class UsersService {
  constructor(
    private readonly repository: UsersRepository,
    private readonly authRepository: AuthRepository,
    private readonly auditWriter: AuditWriter,
  ) {}

  async list(query: ListUsersQueryDto): Promise<UserResponseDto[]> {
    return (await this.repository.list(query)).map(toUserResponse);
  }

  async create(
    input: CreateUserDto,
    context: AdminActionContext,
  ): Promise<UserResponseDto> {
    this.assertUsername(input.username);
    const passwordHash = await hashPassword(`${input.username}@itest`);

    try {
      const user = await this.repository.transaction(async (transaction) => {
        if (await this.repository.findByUsername(input.username, transaction)) {
          throw this.usernameExists();
        }
        const created = await this.repository.create(
          {
            username: input.username,
            displayName: input.displayName,
            passwordHash,
            isAdmin: false,
            status: "active",
            mustChangePassword: false,
          },
          transaction,
        );
        await this.auditWriter.write(
          {
            action: "CREATE",
            actorUserId: context.actorUserId,
            afterData: toSafeAuditUser(created),
            ipAddress: context.ipAddress,
            metadata: {
              entityType: "user",
              eventType: "USER_CREATED",
              targetUserId: created.id,
            },
          },
          transaction,
        );
        return created;
      });
      return toUserResponse(user);
    } catch (error: unknown) {
      if (hasPrismaCode(error, "P2002")) {
        throw this.usernameExists();
      }
      throw error;
    }
  }

  async update(
    userId: string,
    input: UpdateUserDto,
    context: AdminActionContext,
  ): Promise<UserResponseDto> {
    const user = await this.repository.transaction(async (transaction) => {
      const existing = await this.requireUser(userId, transaction);
      if (
        userId === context.actorUserId &&
        input.status === "disabled" &&
        existing.status !== "disabled"
      ) {
        throw new ApiException(
          HttpStatus.CONFLICT,
          "CANNOT_DISABLE_SELF",
          "管理员不能禁用自己的账号",
        );
      }

      const updated = await this.repository.update(
        userId,
        {
          ...(input.displayName !== undefined
            ? { displayName: input.displayName }
            : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
        },
        transaction,
      );
      if (existing.status === "active" && updated.status === "disabled") {
        await this.authRepository.revokeUserSessions(userId, transaction);
      }

      const statusChanged = existing.status !== updated.status;
      await this.auditWriter.write(
        {
          action: "UPDATE",
          actorUserId: context.actorUserId,
          beforeData: toSafeAuditUser(existing),
          afterData: toSafeAuditUser(updated),
          ipAddress: context.ipAddress,
          metadata: {
            entityType: "user",
            eventType: statusChanged
              ? updated.status === "disabled"
                ? "USER_DISABLED"
                : "USER_ENABLED"
              : "USER_UPDATED",
            targetUserId: userId,
          },
        },
        transaction,
      );
      return updated;
    });
    return toUserResponse(user);
  }

  async resetPassword(
    userId: string,
    context: AdminActionContext,
  ): Promise<UserResponseDto> {
    if (userId === context.actorUserId) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        "CANNOT_RESET_OWN_PASSWORD",
        "管理员应通过修改密码功能更新自己的密码",
      );
    }
    const user = await this.repository.transaction(async (transaction) => {
      const existing = await this.requireUser(userId, transaction);
      const passwordHash = await hashPassword(`${existing.username}@itest`);
      const updated = await this.repository.update(
        userId,
        { passwordHash, mustChangePassword: false },
        transaction,
      );
      await this.authRepository.revokeUserSessions(userId, transaction);
      await this.auditWriter.write(
        {
          action: "UPDATE",
          actorUserId: context.actorUserId,
          beforeData: {
            id: existing.id,
            mustChangePassword: existing.mustChangePassword,
          },
          afterData: { id: updated.id, mustChangePassword: false },
          ipAddress: context.ipAddress,
          metadata: {
            entityType: "user",
            eventType: "PASSWORD_RESET",
            targetUserId: userId,
          },
        },
        transaction,
      );
      return updated;
    });
    return toUserResponse(user);
  }

  async remove(
    userId: string,
    context: AdminActionContext,
  ): Promise<{ success: true }> {
    if (userId === context.actorUserId) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        "CANNOT_DELETE_SELF",
        "管理员不能删除自己的账号",
      );
    }
    await this.repository.transaction(async (transaction) => {
      const existing = await this.requireUser(userId, transaction);
      if (existing.isAdmin) {
        throw new ApiException(
          HttpStatus.CONFLICT,
          "CANNOT_DELETE_ADMIN",
          "系统管理员账号不能删除",
        );
      }
      const deletedAt = new Date();
      const deleted = await this.repository.softDelete(userId, deletedAt, transaction);
      await this.authRepository.revokeUserSessions(userId, transaction);
      await this.auditWriter.write(
        {
          action: "DELETE",
          actorUserId: context.actorUserId,
          beforeData: toSafeAuditUser(existing),
          afterData: { ...toSafeAuditUser(deleted), deletedAt: deletedAt.toISOString() },
          ipAddress: context.ipAddress,
          metadata: {
            entityType: "user",
            eventType: "USER_DELETED",
            targetUserId: userId,
          },
        },
        transaction,
      );
    });
    return { success: true };
  }

  private async requireUser(
    userId: string,
    transaction: Prisma.TransactionClient,
  ): Promise<User> {
    const user = await this.repository.findById(userId, transaction);
    if (!user) {
      throw new ApiException(
        HttpStatus.NOT_FOUND,
        "USER_NOT_FOUND",
        "用户不存在",
      );
    }
    return user;
  }

  private assertUsername(username: string): void {
    if (/\p{Script=Han}/u.test(username)) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        "USERNAME_CONTAINS_CHINESE",
        "登录账号不能包含中文字符",
      );
    }
  }

  private usernameExists(): ApiException {
    return new ApiException(
      HttpStatus.CONFLICT,
      "USERNAME_ALREADY_EXISTS",
      "用户名已存在",
    );
  }
}
