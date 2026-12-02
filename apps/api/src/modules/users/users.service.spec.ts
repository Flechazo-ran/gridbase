import { HttpStatus } from "@nestjs/common";

import type { User } from "../../generated/prisma/client";
import type { AuditWriter } from "../audit/audit-writer.service";
import type { AuthRepository } from "../auth/auth.repository";
import { UsersRepository } from "./users.repository";
import { UsersService } from "./users.service";

const normalUser = {
  id: "user-1",
  username: "normal",
  displayName: "Normal User",
  passwordHash: "not-used",
  isAdmin: false,
  status: "active",
  mustChangePassword: false,
  lastLoginAt: null,
  createdAt: new Date("2026-09-22T00:00:00.000Z"),
  updatedAt: new Date("2026-09-22T00:00:00.000Z"),
  deletedAt: null,
} satisfies User;

function createService(target: User = normalUser) {
  const transaction = {};
  const repository = {
    transaction: jest.fn(async (operation) => operation(transaction)),
    findById: jest.fn().mockResolvedValue(target),
    softDelete: jest.fn(async (_userId, deletedAt: Date) => ({
      ...target,
      status: "disabled",
      deletedAt,
    })),
  };
  const authRepository = { revokeUserSessions: jest.fn() };
  const auditWriter = { write: jest.fn() };
  const service = new UsersService(
    repository as unknown as UsersRepository,
    authRepository as unknown as AuthRepository,
    auditWriter as unknown as AuditWriter,
  );

  return { auditWriter, authRepository, repository, service, transaction };
}

describe("UsersService.remove", () => {
  it("soft-deletes a normal user, revokes sessions, and records an audit event", async () => {
    const { auditWriter, authRepository, repository, service, transaction } =
      createService();

    await expect(
      service.remove(normalUser.id, {
        actorUserId: "admin-1",
        ipAddress: "127.0.0.1",
      }),
    ).resolves.toEqual({ success: true });

    expect(repository.softDelete).toHaveBeenCalledWith(
      normalUser.id,
      expect.any(Date),
      transaction,
    );
    expect(authRepository.revokeUserSessions).toHaveBeenCalledWith(
      normalUser.id,
      transaction,
    );
    expect(auditWriter.write).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "DELETE",
        actorUserId: "admin-1",
        metadata: {
          entityType: "user",
          eventType: "USER_DELETED",
          targetUserId: normalUser.id,
        },
      }),
      transaction,
    );
  });

  it("does not allow an administrator to delete their own account", async () => {
    const { repository, service } = createService();

    await expect(
      service.remove("admin-1", {
        actorUserId: "admin-1",
        ipAddress: null,
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      response: expect.objectContaining({ code: "CANNOT_DELETE_SELF" }),
    });
    expect(repository.transaction).not.toHaveBeenCalled();
  });

  it("does not allow deletion of another system administrator", async () => {
    const { repository, service } = createService({
      ...normalUser,
      id: "admin-2",
      isAdmin: true,
    });

    await expect(
      service.remove("admin-2", {
        actorUserId: "admin-1",
        ipAddress: null,
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.CONFLICT,
      response: expect.objectContaining({ code: "CANNOT_DELETE_ADMIN" }),
    });
    expect(repository.softDelete).not.toHaveBeenCalled();
  });
});
