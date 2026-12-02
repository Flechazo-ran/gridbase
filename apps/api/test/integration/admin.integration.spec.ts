import { randomUUID } from "node:crypto";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaPg } from "@prisma/adapter-pg";
import argon2 from "argon2";
import request, { type Response } from "supertest";

import { AppModule } from "../../src/app.module";
import { configureApp } from "../../src/app.setup";
import { PrismaClient } from "../../src/generated/prisma/client";
import { hashPassword } from "../../src/modules/auth/auth.crypto";
import { PermissionService } from "../../src/modules/permissions/permissions.service";

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing User administration integration environment: ${name}`);
  return value;
}

const databaseUrl = requiredEnvironment("DATABASE_URL");
const adminUsername = "admin";
const adminPassword = "admin";
const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
const targetUsername = `user_management_target_${suffix}`;
const defaultTargetPassword = `${targetUsername}@itest`;
const changedTargetPassword = `Changed-${randomUUID()}`;
const guardPassword = `Guard-${randomUUID()}`;
const forcedAdminPassword = `Forced-${randomUUID()}`;

const prisma = new PrismaClient({ adapter: new PrismaPg(databaseUrl) });

function getCookie(response: Response): string {
  const cookies = response.headers["set-cookie"];
  if (!Array.isArray(cookies) || typeof cookies[0] !== "string") {
    throw new Error("Expected a Set-Cookie header");
  }
  const pair = cookies[0].split(";", 1)[0];
  if (!pair) throw new Error("Expected a cookie pair");
  return pair;
}

function expectCode(code: string) {
  return (response: Response): void => {
    expect(response.body).toMatchObject({ code, details: {} });
  };
}

function safeJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    typeof item === "bigint" ? item.toString() : item,
  );
}

async function createPermissionFixtureTable(
  name: string,
  position: number,
  createdById: string,
): Promise<{ id: string }> {
  return prisma.$transaction(async (transaction) => {
    const table = await transaction.dataTable.create({
      data: { name, position, createdById },
    });
    const primaryField = await transaction.dataField.create({
      data: {
        tableId: table.id,
        name: "名称",
        fieldType: "text",
        position: 0,
        config: {},
      },
    });
    return transaction.dataTable.update({
      where: { id: table.id },
      data: { primaryFieldId: primaryField.id },
      select: { id: true },
    });
  });
}

describe("User administration user management and table permissions integration", () => {
  let app: INestApplication;
  let permissionService: PermissionService;
  let adminId: string;
  let adminCookie: string;
  let guardUserId: string;
  let guardCookie: string;
  let forcedAdminId: string;
  let forcedAdminCookie: string;
  let targetUserId: string;
  let targetCookie: string;
  let tableAId: string;
  let tableBId: string;
  let deletedTableId: string;

  beforeAll(async () => {
    await prisma.$connect();
    const seededAdmin = await prisma.user.findFirstOrThrow({
      where: { username: adminUsername, deletedAt: null },
    });
    adminId = seededAdmin.id;
    await prisma.user.update({
      where: { id: adminId },
      data: { mustChangePassword: false },
    });

    const guardUser = await prisma.user.create({
      data: {
        username: `user_management_guard_${suffix}`,
        displayName: "User Management Guard User",
        passwordHash: await hashPassword(guardPassword),
        mustChangePassword: false,
      },
    });
    guardUserId = guardUser.id;
    const forcedAdmin = await prisma.user.create({
      data: {
        username: `user_management_forced_root_${suffix}`,
        displayName: "User Management Forced Root",
        passwordHash: await hashPassword(forcedAdminPassword),
        isAdmin: true,
        mustChangePassword: true,
      },
    });
    forcedAdminId = forcedAdmin.id;

    const tableA = await createPermissionFixtureTable(
      `user_management_table_a_${suffix}`,
      1,
      adminId,
    );
    const tableB = await createPermissionFixtureTable(
      `user_management_table_b_${suffix}`,
      2,
      adminId,
    );
    const deletedTable = await prisma.dataTable.create({
      data: {
        name: `user_management_deleted_${suffix}`,
        position: 3,
        createdById: adminId,
        deletedAt: new Date(),
      },
    });
    tableAId = tableA.id;
    tableBId = tableB.id;
    deletedTableId = deletedTable.id;

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    permissionService = app.get(PermissionService);

    adminCookie = getCookie(
      await request(app.getHttpServer())
        .post("/api/auth/login")
        .send({ username: adminUsername, password: adminPassword })
        .expect(200),
    );
    guardCookie = getCookie(
      await request(app.getHttpServer())
        .post("/api/auth/login")
        .send({ username: guardUser.username, password: guardPassword })
        .expect(200),
    );
    forcedAdminCookie = getCookie(
      await request(app.getHttpServer())
        .post("/api/auth/login")
        .send({
          username: `user_management_forced_root_${suffix}`,
          password: forcedAdminPassword,
        })
        .expect(200),
    );
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it("enforces unauthenticated and normal-user boundaries without a forced-password gate", async () => {
    await request(app.getHttpServer())
      .get("/api/users")
      .expect(401)
      .expect(expectCode("UNAUTHORIZED"));
    await request(app.getHttpServer())
      .get("/api/users")
      .set("Cookie", guardCookie)
      .expect(403)
      .expect(expectCode("FORBIDDEN"));
    await request(app.getHttpServer())
      .get("/api/users")
      .set("Cookie", forcedAdminCookie)
      .expect(200);
    await request(app.getHttpServer())
      .get("/api/users")
      .set("Cookie", adminCookie)
      .expect(200);
  });

  it("lists usable permission fixture tables for the administrator", async () => {
    const response = await request(app.getHttpServer())
      .get("/api/tables")
      .set("Cookie", adminCookie)
      .expect(200);
    expect(response.body.map((table: { id: string }) => table.id)).toEqual([
      tableAId,
      tableBId,
    ]);
  });

  it("creates a safe Argon2id normal user and writes a safe audit event", async () => {
    const response = await request(app.getHttpServer())
      .post("/api/users")
      .set("Cookie", adminCookie)
      .send({
        username: targetUsername,
        displayName: "User Management Target",
      })
      .expect(201);
    targetUserId = response.body.id as string;
    expect(response.body).toMatchObject({
      isAdmin: false,
      status: "active",
      mustChangePassword: false,
    });
    expect(response.body).not.toHaveProperty("passwordHash");

    const stored = await prisma.user.findUniqueOrThrow({ where: { id: targetUserId } });
    expect(stored.passwordHash).toMatch(/^\$argon2id\$/);
    await expect(argon2.verify(stored.passwordHash, defaultTargetPassword)).resolves.toBe(true);
    expect(await prisma.tablePermission.count({ where: { userId: targetUserId } })).toBe(0);

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { userId: adminId, metadata: { path: ["targetUserId"], equals: targetUserId } },
      orderBy: { createdAt: "desc" },
    });
    expect(audit.action).toBe("CREATE");
    expect(safeJson(audit)).not.toContain(defaultTargetPassword);
    expect(safeJson(audit)).not.toContain(stored.passwordHash);
  });

  it("rejects duplicate and Chinese usernames while allowing non-Chinese symbols", async () => {
    await request(app.getHttpServer())
      .post("/api/users")
      .set("Cookie", adminCookie)
      .send({
        username: `USER_MANAGEMENT_TARGET_${suffix}`,
        displayName: "Duplicate",
      })
      .expect(409)
      .expect(expectCode("USERNAME_ALREADY_EXISTS"));
    await request(app.getHttpServer())
      .post("/api/users")
      .set("Cookie", adminCookie)
      .send({ username: `中文_${suffix}`, displayName: "Chinese" })
      .expect(400)
      .expect(expectCode("USERNAME_CONTAINS_CHINESE"));
    const symbolUsername = `user_management+symbol!${suffix}`;
    const symbol = await request(app.getHttpServer())
      .post("/api/users")
      .set("Cookie", adminCookie)
      .send({ username: symbolUsername, displayName: "Symbol User" })
      .expect(201);
    const symbolStored = await prisma.user.findUniqueOrThrow({ where: { id: symbol.body.id as string } });
    await expect(argon2.verify(symbolStored.passwordHash, `${symbolUsername}@itest`)).resolves.toBe(true);
    await request(app.getHttpServer())
      .post("/api/users")
      .set("Cookie", adminCookie)
      .send({
        username: `user_management_attempt_${suffix}`,
        displayName: "Admin Attempt",
        isAdmin: true,
      })
      .expect(400)
      .expect(expectCode("VALIDATION_ERROR"));
  });

  it("updates only displayName/status and blocks immutable fields and self-disable", async () => {
    await request(app.getHttpServer())
      .patch(`/api/users/${targetUserId}`)
      .set("Cookie", adminCookie)
      .send({ displayName: "User Management Updated Target" })
      .expect(200)
      .expect((response: Response) => {
        expect(response.body.displayName).toBe("User Management Updated Target");
      });
    await request(app.getHttpServer())
      .patch(`/api/users/${targetUserId}`)
      .set("Cookie", adminCookie)
      .send({ username: "changed" })
      .expect(400)
      .expect(expectCode("VALIDATION_ERROR"));
    await request(app.getHttpServer())
      .patch(`/api/users/${targetUserId}`)
      .set("Cookie", adminCookie)
      .send({ isAdmin: true })
      .expect(400)
      .expect(expectCode("VALIDATION_ERROR"));
    await request(app.getHttpServer())
      .patch(`/api/users/${adminId}`)
      .set("Cookie", adminCookie)
      .send({ status: "disabled" })
      .expect(409)
      .expect(expectCode("CANNOT_DISABLE_SELF"));
  });

  it("revokes active sessions on disable and never restores them on enable", async () => {
    targetCookie = getCookie(
      await request(app.getHttpServer())
        .post("/api/auth/login")
        .send({ username: targetUsername, password: defaultTargetPassword })
        .expect(200),
    );
    await request(app.getHttpServer())
      .get("/api/auth/me")
      .set("Cookie", targetCookie)
      .expect(200);
    await request(app.getHttpServer())
      .patch(`/api/users/${targetUserId}`)
      .set("Cookie", adminCookie)
      .send({ status: "disabled" })
      .expect(200);
    await request(app.getHttpServer())
      .get("/api/auth/me")
      .set("Cookie", targetCookie)
      .expect(401);
    expect(
      await prisma.authSession.count({ where: { userId: targetUserId, revokedAt: null } }),
    ).toBe(0);

    await request(app.getHttpServer())
      .patch(`/api/users/${targetUserId}`)
      .set("Cookie", adminCookie)
      .send({ status: "active" })
      .expect(200);
    await request(app.getHttpServer())
      .get("/api/auth/me")
      .set("Cookie", targetCookie)
      .expect(401);
    targetCookie = getCookie(
      await request(app.getHttpServer())
        .post("/api/auth/login")
        .send({ username: targetUsername, password: defaultTargetPassword })
        .expect(200),
    );
  });

  it("resets passwords to username@itest without forced change and revokes sessions", async () => {
    await request(app.getHttpServer())
      .post("/api/auth/change-password")
      .set("Cookie", targetCookie)
      .send({ currentPassword: defaultTargetPassword, newPassword: changedTargetPassword })
      .expect(200);
    await request(app.getHttpServer()).get("/api/auth/me").set("Cookie", targetCookie).expect(401);
    targetCookie = getCookie(await request(app.getHttpServer())
      .post("/api/auth/login")
      .send({ username: targetUsername, password: changedTargetPassword })
      .expect(200));
    await request(app.getHttpServer())
      .post(`/api/users/${targetUserId}/reset-password`)
      .set("Cookie", adminCookie)
      .send({})
      .expect(200)
      .expect((response: Response) => {
        expect(response.body.mustChangePassword).toBe(false);
        expect(response.body).not.toHaveProperty("passwordHash");
      });
    await request(app.getHttpServer())
      .get("/api/users")
      .set("Cookie", adminCookie)
      .expect(200);
    await request(app.getHttpServer())
      .get("/api/auth/me")
      .set("Cookie", targetCookie)
      .expect(401);
    await request(app.getHttpServer())
      .post("/api/auth/login")
      .send({ username: targetUsername, password: changedTargetPassword })
      .expect(401);
    await request(app.getHttpServer())
      .get("/api/users")
      .set("Cookie", adminCookie)
      .expect(200);
    const login = await request(app.getHttpServer())
      .post("/api/auth/login")
      .send({ username: targetUsername, password: defaultTargetPassword })
      .expect(200);
    expect(login.body.mustChangePassword).toBe(false);
    await request(app.getHttpServer())
      .get("/api/users")
      .set("Cookie", adminCookie)
      .expect(200);

    const stored = await prisma.user.findUniqueOrThrow({ where: { id: targetUserId } });
    expect(stored.passwordHash).toMatch(/^\$argon2id\$/);
    await expect(argon2.verify(stored.passwordHash, defaultTargetPassword)).resolves.toBe(true);
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: {
        userId: adminId,
        metadata: { path: ["eventType"], equals: "PASSWORD_RESET" },
      },
      orderBy: { createdAt: "desc" },
    });
    expect(safeJson(audit)).not.toContain(defaultTargetPassword);
    expect(safeJson(audit)).not.toContain(stored.passwordHash);

    await request(app.getHttpServer())
      .post(`/api/users/${adminId}/reset-password`)
      .set("Cookie", adminCookie)
      .send({})
      .expect(409)
      .expect(expectCode("CANNOT_RESET_OWN_PASSWORD"));
    await request(app.getHttpServer())
      .get("/api/users")
      .set("Cookie", adminCookie)
      .expect(200);
  });

  it("returns a complete matrix with no row equal to none", async () => {
    const response = await request(app.getHttpServer())
      .get(`/api/users/${targetUserId}/permissions`)
      .set("Cookie", adminCookie)
      .expect(200);
    expect(response.body.implicitAdmin).toBe(false);
    expect(response.body.permissions).toEqual([
      {
        tableId: tableAId,
        tableName: `user_management_table_a_${suffix}`,
        permission: null,
      },
      {
        tableId: tableBId,
        tableName: `user_management_table_b_${suffix}`,
        permission: null,
      },
    ]);
  });

  it("persists inherited view/edit/manage access and administrator implicit access", async () => {
    await request(app.getHttpServer())
      .put(`/api/users/${targetUserId}/permissions`)
      .set("Cookie", adminCookie)
      .send({
        permissions: [
          { tableId: tableAId, permission: "view" },
          { tableId: tableBId, permission: "edit" },
        ],
      })
      .expect(200);
    await expect(permissionService.canViewTable(targetUserId, tableAId)).resolves.toBe(true);
    await expect(permissionService.canEditTable(targetUserId, tableAId)).resolves.toBe(false);
    await expect(permissionService.canViewTable(targetUserId, tableBId)).resolves.toBe(true);
    await expect(permissionService.canEditTable(targetUserId, tableBId)).resolves.toBe(true);
    await expect(permissionService.canManageTable(targetUserId, tableBId)).resolves.toBe(false);

    await request(app.getHttpServer())
      .put(`/api/users/${targetUserId}/permissions`)
      .set("Cookie", adminCookie)
      .send({ permissions: [{ tableId: tableAId, permission: "manage" }] })
      .expect(200);
    await expect(permissionService.requireView(targetUserId, tableAId)).resolves.toBeUndefined();
    await expect(permissionService.requireEdit(targetUserId, tableAId)).resolves.toBeUndefined();
    await expect(permissionService.requireManage(targetUserId, tableAId)).resolves.toBeUndefined();
    await expect(permissionService.requireManage(adminId, tableAId)).resolves.toBeUndefined();
    await expect(permissionService.canViewTable(adminId, deletedTableId)).resolves.toBe(false);
  });

  it("uses sparse full replacement and preserves permissions while disabled", async () => {
    expect(
      await prisma.tablePermission.findUnique({
        where: { userId_tableId: { userId: targetUserId, tableId: tableBId } },
      }),
    ).toBeNull();
    await request(app.getHttpServer())
      .put(`/api/users/${targetUserId}/permissions`)
      .set("Cookie", adminCookie)
      .send({ permissions: [] })
      .expect(200);
    expect(await prisma.tablePermission.count({ where: { userId: targetUserId } })).toBe(0);

    await request(app.getHttpServer())
      .put(`/api/users/${targetUserId}/permissions`)
      .set("Cookie", adminCookie)
      .send({ permissions: [{ tableId: tableAId, permission: "view" }] })
      .expect(200);
    await request(app.getHttpServer())
      .patch(`/api/users/${targetUserId}`)
      .set("Cookie", adminCookie)
      .send({ status: "disabled" })
      .expect(200);
    expect(await prisma.tablePermission.count({ where: { userId: targetUserId } })).toBe(1);
    await expect(permissionService.canViewTable(targetUserId, tableAId)).resolves.toBe(false);
    await request(app.getHttpServer())
      .patch(`/api/users/${targetUserId}`)
      .set("Cookie", adminCookie)
      .send({ status: "active" })
      .expect(200);
    await expect(permissionService.canViewTable(targetUserId, tableAId)).resolves.toBe(true);
  });

  it("rejects invalid, duplicate, unknown, deleted, and administrator permission writes atomically", async () => {
    const before = await prisma.tablePermission.findMany({ where: { userId: targetUserId } });
    await request(app.getHttpServer())
      .put(`/api/users/${targetUserId}/permissions`)
      .set("Cookie", adminCookie)
      .send({ permissions: [{ tableId: tableAId, permission: "none" }] })
      .expect(400)
      .expect(expectCode("INVALID_TABLE_PERMISSION"));
    await request(app.getHttpServer())
      .put(`/api/users/${targetUserId}/permissions`)
      .set("Cookie", adminCookie)
      .send({ permissions: [{ tableId: tableAId, permission: "owner" }] })
      .expect(400)
      .expect(expectCode("INVALID_TABLE_PERMISSION"));
    await request(app.getHttpServer())
      .put(`/api/users/${targetUserId}/permissions`)
      .set("Cookie", adminCookie)
      .send({
        permissions: [
          { tableId: tableAId, permission: "view" },
          { tableId: tableAId, permission: "edit" },
        ],
      })
      .expect(400)
      .expect(expectCode("DUPLICATE_TABLE_ID"));
    for (const unknownTableId of [randomUUID(), deletedTableId]) {
      await request(app.getHttpServer())
        .put(`/api/users/${targetUserId}/permissions`)
        .set("Cookie", adminCookie)
        .send({ permissions: [{ tableId: unknownTableId, permission: "edit" }] })
        .expect(404)
        .expect(expectCode("TABLE_NOT_FOUND"));
    }
    expect(await prisma.tablePermission.findMany({ where: { userId: targetUserId } })).toEqual(
      before,
    );
    await request(app.getHttpServer())
      .put(`/api/users/${adminId}/permissions`)
      .set("Cookie", adminCookie)
      .send({ permissions: [] })
      .expect(409)
      .expect(expectCode("ADMIN_HAS_IMPLICIT_PERMISSIONS"));
    await request(app.getHttpServer())
      .get(`/api/users/${targetUserId}/permissions`)
      .set("Cookie", guardCookie)
      .expect(403)
      .expect(expectCode("FORBIDDEN"));
  });

  it("writes status, reset, and permission audits without credentials or session material", async () => {
    const audits = await prisma.auditLog.findMany({
      where: { userId: adminId },
      orderBy: { createdAt: "asc" },
    });
    const events = audits.map((audit) =>
      typeof audit.metadata === "object" && audit.metadata && "eventType" in audit.metadata
        ? audit.metadata.eventType
        : null,
    );
    expect(events).toEqual(
      expect.arrayContaining([
        "USER_CREATED",
        "USER_UPDATED",
        "USER_DISABLED",
        "USER_ENABLED",
        "PASSWORD_RESET",
        "TABLE_PERMISSIONS_UPDATED",
      ]),
    );
    const serialized = safeJson(audits);
    for (const secret of [defaultTargetPassword, changedTargetPassword, adminPassword]) {
      expect(serialized).not.toContain(secret);
    }
    expect(serialized).not.toMatch(/\$argon2id\$/);
    expect(serialized).not.toMatch(/[0-9a-f]{64}/);
    expect(await prisma.user.count({ where: { id: guardUserId } })).toBe(1);
  });

  it("does not let an incomplete legacy table block the usable table list", async () => {
    const incomplete = await prisma.dataTable.create({
      data: {
        name: `user_management_incomplete_${suffix}`,
        position: 99,
        createdById: adminId,
      },
    });

    const response = await request(app.getHttpServer())
      .get("/api/tables")
      .set("Cookie", adminCookie)
      .expect(200);

    expect(response.body.map((table: { id: string }) => table.id)).toEqual([
      tableAId,
      tableBId,
    ]);
    expect(response.body.map((table: { id: string }) => table.id)).not.toContain(
      incomplete.id,
    );
  });

  it("soft-deletes only normal users, revokes sessions, and preserves an audit trail", async () => {
    await request(app.getHttpServer())
      .delete(`/api/users/${adminId}`)
      .set("Cookie", adminCookie)
      .expect(409)
      .expect(expectCode("CANNOT_DELETE_SELF"));
    await request(app.getHttpServer())
      .delete(`/api/users/${forcedAdminId}`)
      .set("Cookie", adminCookie)
      .expect(409)
      .expect(expectCode("CANNOT_DELETE_ADMIN"));

    await request(app.getHttpServer())
      .delete(`/api/users/${targetUserId}`)
      .set("Cookie", adminCookie)
      .expect(200)
      .expect({ success: true });

    const deleted = await prisma.user.findUniqueOrThrow({ where: { id: targetUserId } });
    expect(deleted.deletedAt).not.toBeNull();
    expect(deleted.status).toBe("disabled");
    expect(await prisma.authSession.count({ where: { userId: targetUserId, revokedAt: null } })).toBe(0);
    await request(app.getHttpServer())
      .get("/api/users")
      .set("Cookie", adminCookie)
      .expect(200)
      .expect((response: Response) => {
        expect(response.body.map((user: { id: string }) => user.id)).not.toContain(targetUserId);
      });
    await request(app.getHttpServer())
      .post("/api/auth/login")
      .send({ username: targetUsername, password: defaultTargetPassword })
      .expect(401);

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: {
        userId: adminId,
        action: "DELETE",
        metadata: { path: ["eventType"], equals: "USER_DELETED" },
      },
      orderBy: { createdAt: "desc" },
    });
    expect(audit.metadata).toMatchObject({ targetUserId });
    expect(safeJson(audit)).not.toMatch(/\$argon2id\$/);
  });
});
