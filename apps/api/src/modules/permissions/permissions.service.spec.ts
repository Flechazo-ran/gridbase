import { HttpStatus } from "@nestjs/common";

import type { User } from "../../generated/prisma/client";
import type { AuditWriter } from "../audit/audit-writer.service";
import type { PermissionsRepository } from "./permissions.repository";
import { PermissionService } from "./permissions.service";

const user = {
  id: "user-1",
  username: "normal",
  displayName: "Normal User",
  passwordHash: "not-used",
  isAdmin: false,
  status: "active",
  mustChangePassword: false,
  lastLoginAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  deletedAt: null,
} satisfies User;

const table = { id: "table-1", name: "Table 1", position: 0 };

function createService() {
  const repository = {
    findUser: jest.fn().mockResolvedValue(user),
    findActiveTable: jest.fn().mockResolvedValue(table),
    findStoredPermission: jest.fn(),
  };
  const auditWriter = { write: jest.fn() };
  const service = new PermissionService(
    repository as unknown as PermissionsRepository,
    auditWriter as unknown as AuditWriter,
  );
  return { auditWriter, repository, service };
}

describe("PermissionService", () => {
  it("keeps the frozen rank ordering in one shared model", () => {
    const { service } = createService();

    expect(service.getPermissionLevel("unauthorized")).toBe(0);
    expect(service.getPermissionLevel("view")).toBe(10);
    expect(service.getPermissionLevel("edit")).toBe(20);
    expect(service.getPermissionLevel("manage")).toBe(30);
    expect(service.getPermissionLevel("admin")).toBe(100);
  });

  it("treats a missing permission row as unauthorized", async () => {
    const { repository, service } = createService();
    repository.findStoredPermission.mockResolvedValue(null);

    await expect(service.getEffectivePermission(user.id, table.id)).resolves.toBe(
      "unauthorized",
    );
    await expect(service.canViewTable(user.id, table.id)).resolves.toBe(false);
  });

  it.each([
    ["view", true, false, false],
    ["edit", true, true, false],
    ["manage", true, true, true],
  ] as const)(
    "applies inherited access for %s",
    async (permission, canView, canEdit, canManage) => {
      const { repository, service } = createService();
      repository.findStoredPermission.mockResolvedValue({ permission });

      await expect(service.canViewTable(user.id, table.id)).resolves.toBe(canView);
      await expect(service.canEditTable(user.id, table.id)).resolves.toBe(canEdit);
      await expect(service.canManageTable(user.id, table.id)).resolves.toBe(
        canManage,
      );
    },
  );

  it("gives active administrators implicit access without reading a row", async () => {
    const { repository, service } = createService();
    repository.findUser.mockResolvedValue({ ...user, isAdmin: true });

    await expect(service.getEffectivePermission(user.id, table.id)).resolves.toBe(
      "admin",
    );
    await expect(service.requireManage(user.id, table.id)).resolves.toBeUndefined();
    expect(repository.findStoredPermission).not.toHaveBeenCalled();
  });

  it("denies a deleted table before applying the administrator bypass", async () => {
    const { repository, service } = createService();
    repository.findUser.mockResolvedValue({ ...user, isAdmin: true });
    repository.findActiveTable.mockResolvedValue(null);

    await expect(service.getEffectivePermission(user.id, table.id)).resolves.toBe(
      "unauthorized",
    );
    await expect(service.requireView(user.id, table.id)).rejects.toMatchObject({
      status: HttpStatus.FORBIDDEN,
    });
  });

  it("denies disabled users while leaving their stored row untouched", async () => {
    const { repository, service } = createService();
    repository.findUser.mockResolvedValue({ ...user, status: "disabled" });

    await expect(service.getEffectivePermission(user.id, table.id)).resolves.toBe(
      "unauthorized",
    );
    expect(repository.findStoredPermission).not.toHaveBeenCalled();
  });

  it("fails closed on an invalid stored permission", async () => {
    const { repository, service } = createService();
    repository.findStoredPermission.mockResolvedValue({ permission: "owner" });

    await expect(service.getEffectivePermission(user.id, table.id)).rejects.toEqual(
      expect.objectContaining({ status: HttpStatus.INTERNAL_SERVER_ERROR }),
    );
  });

  it("uses the unified FORBIDDEN error for insufficient access", async () => {
    const { repository, service } = createService();
    repository.findStoredPermission.mockResolvedValue({ permission: "view" });

    await expect(service.requireEdit(user.id, table.id)).rejects.toMatchObject({
      status: HttpStatus.FORBIDDEN,
      response: expect.objectContaining({ code: "FORBIDDEN" }),
    });
  });
});
