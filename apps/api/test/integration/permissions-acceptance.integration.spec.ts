import { randomUUID } from "node:crypto";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaPg } from "@prisma/adapter-pg";
import request, { type Response } from "supertest";

import { AppModule } from "../../src/app.module";
import { configureApp } from "../../src/app.setup";
import { PrismaClient } from "../../src/generated/prisma/client";
import { hashPassword } from "../../src/modules/auth/auth.crypto";

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing Permission acceptance integration environment: ${name}`);
  return value;
}

function cookie(response: Response): string {
  const values = response.headers["set-cookie"];
  if (!Array.isArray(values) || !values[0]) throw new Error("Missing session cookie");
  return values[0].split(";", 1)[0]!;
}

const databaseUrl = requiredEnvironment("DATABASE_URL");
const prisma = new PrismaClient({ adapter: new PrismaPg(databaseUrl) });
const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
const userPassword = `Permission acceptance2-${randomUUID()}`;

describe("Permission acceptance administrator permission management acceptance", () => {
  let app: INestApplication;
  let adminId: string;
  let adminCookie: string;
  let userId: string;
  let userCookie: string;
  let otherUserId: string;
  let tableAId: string;
  let tableBId: string;
  let tableAFieldId: string;
  let tableARecordId: string;
  let tableBFieldId: string;
  let tableBRecordId: string;

  const server = () => app.getHttpServer();

  async function login(username: string, password: string): Promise<string> {
    return cookie(
      await request(server())
        .post("/api/auth/login")
        .send({ username, password })
        .expect(200),
    );
  }

  function previewCsv(authCookie: string, tableId: string, text: string) {
    return request(server())
      .post(`/api/tables/${tableId}/imports/preview`)
      .set("Cookie", authCookie)
      .field("encoding", "auto")
      .field("delimiter", "auto")
      .attach("file", Buffer.from(`\ufeff${text}`), {
        filename: "permissions.csv",
        contentType: "text/csv",
      });
  }

  async function setPermissions(
    permissions: Array<{ tableId: string; permission: "view" | "edit" | "manage" }>,
  ) {
    return request(server())
      .put(`/api/users/${userId}/permissions`)
      .set("Cookie", adminCookie)
      .send({ permissions })
      .expect(200);
  }

  async function expectGrants(
    expected: Array<{ tableId: string; permission: "view" | "edit" | "manage" }>,
  ): Promise<void> {
    const stored = await prisma.tablePermission.findMany({
      where: { userId },
      select: { tableId: true, permission: true },
      orderBy: { tableId: "asc" },
    });
    expect(stored).toEqual(
      [...expected].sort((left, right) => left.tableId.localeCompare(right.tableId)),
    );
    for (const permission of expected) {
      await expect(
        prisma.tablePermission.count({
          where: { userId, tableId: permission.tableId },
        }),
      ).resolves.toBe(1);
    }
  }

  beforeAll(async () => {
    await prisma.$connect();
    const admin = await prisma.user.findFirstOrThrow({
      where: { username: "admin", isAdmin: true, status: "active", deletedAt: null },
    });
    adminId = admin.id;

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();

    adminCookie = await login("admin", "admin");
    const passwordHash = await hashPassword(userPassword);
    const [normal, other] = await Promise.all([
      prisma.user.create({
        data: {
          username: `permissions_user_${suffix}`,
          displayName: "Permission acceptance User",
          passwordHash,
          status: "active",
          mustChangePassword: false,
        },
      }),
      prisma.user.create({
        data: {
          username: `permissions_other_${suffix}`,
          displayName: "Permission acceptance Other User",
          passwordHash,
          status: "active",
          mustChangePassword: false,
        },
      }),
    ]);
    userId = normal.id;
    otherUserId = other.id;
    userCookie = await login(normal.username, userPassword);

    const tableA = await request(server())
      .post("/api/tables")
      .set("Cookie", adminCookie)
      .send({ name: `permissions_table_a_${suffix}` })
      .expect(201);
    tableAId = tableA.body.id as string;
    tableAFieldId = tableA.body.primaryFieldId as string;
    const tableB = await request(server())
      .post("/api/tables")
      .set("Cookie", adminCookie)
      .send({ name: `permissions_table_b_${suffix}` })
      .expect(201);
    tableBId = tableB.body.id as string;
    tableBFieldId = tableB.body.primaryFieldId as string;

    const [recordA, recordB] = await Promise.all([
      request(server())
        .post(`/api/tables/${tableAId}/records`)
        .set("Cookie", adminCookie)
        .send({ data: { [tableAFieldId]: "permissions-a" } })
        .expect(201),
      request(server())
        .post(`/api/tables/${tableBId}/records`)
        .set("Cookie", adminCookie)
        .send({ data: { [tableBFieldId]: "permissions-b" } })
        .expect(201),
    ]);
    tableARecordId = recordA.body.id as string;
    tableBRecordId = recordB.body.id as string;

    // Establish the required cross-table baseline through the real admin API.
    await setPermissions([{ tableId: tableBId, permission: "edit" }]);
    await expectGrants([{ tableId: tableBId, permission: "edit" }]);
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it("moves NONE to VIEW without affecting the EDIT grant on another table", async () => {
    const response = await setPermissions([
      { tableId: tableAId, permission: "view" },
      { tableId: tableBId, permission: "edit" },
    ]);
    expect(response.body.permissions).toEqual(expect.arrayContaining([
      expect.objectContaining({ tableId: tableAId, permission: "view" }),
      expect.objectContaining({ tableId: tableBId, permission: "edit" }),
    ]));
    await expectGrants([
      { tableId: tableAId, permission: "view" },
      { tableId: tableBId, permission: "edit" },
    ]);

    await request(server()).get(`/api/tables/${tableAId}/records`).set("Cookie", userCookie).expect(200);
    await request(server())
      .patch(`/api/records/${tableARecordId}/cells/${tableAFieldId}`)
      .set("Cookie", userCookie)
      .send({ version: 1, value: "view-must-not-edit" })
      .expect(403);
    await request(server()).get(`/api/tables/${tableAId}/imports/template`).set("Cookie", userCookie).expect(403);
    await previewCsv(userCookie, tableAId, "名称\r\nblocked\r\n").expect(403);
    await request(server())
      .post(`/api/tables/${tableAId}/exports`)
      .set("Cookie", userCookie)
      .send({ format: "csv", scope: "table" })
      .expect(403);
    await request(server())
      .put(`/api/users/${userId}/permissions`)
      .set("Cookie", userCookie)
      .send({ permissions: [{ tableId: tableAId, permission: "edit" }] })
      .expect(403);
    await request(server())
      .patch(`/api/records/${tableBRecordId}/cells/${tableBFieldId}`)
      .set("Cookie", userCookie)
      .send({ version: 1, value: "table-b-still-editable" })
      .expect(200);
  });

  it("moves VIEW to EDIT and allows representative editing, template download, and import", async () => {
    await setPermissions([
      { tableId: tableAId, permission: "edit" },
      { tableId: tableBId, permission: "edit" },
    ]);
    await expectGrants([
      { tableId: tableAId, permission: "edit" },
      { tableId: tableBId, permission: "edit" },
    ]);

    await request(server())
      .patch(`/api/records/${tableARecordId}/cells/${tableAFieldId}`)
      .set("Cookie", userCookie)
      .send({ version: 1, value: "edit-accepted" })
      .expect(200);
    await request(server()).get(`/api/tables/${tableAId}/imports/template`).set("Cookie", userCookie).expect(200);
    await request(server())
      .post(`/api/tables/${tableAId}/exports`)
      .set("Cookie", userCookie)
      .send({ format: "csv", scope: "table" })
      .expect(403);
    await request(server())
      .put(`/api/users/${userId}/permissions`)
      .set("Cookie", userCookie)
      .send({ permissions: [{ tableId: tableAId, permission: "manage" }] })
      .expect(403);

    const preview = await previewCsv(userCookie, tableAId, "名称\r\npermissions-imported\r\n").expect(200);
    const input = {
      headerRow: 1,
      encoding: "utf-8",
      delimiter: "comma",
      mappings: [{ sourceColumnIndex: 0, targetFieldId: tableAFieldId }],
    };
    const validated = await request(server())
      .post(`/api/tables/${tableAId}/imports/${preview.body.importSessionId as string}/validate`)
      .set("Cookie", userCookie)
      .send(input)
      .expect(200);
    expect(validated.body).toMatchObject({ canCommit: true, validRows: 1, errorCount: 0 });
    await request(server())
      .post(`/api/tables/${tableAId}/imports/${preview.body.importSessionId as string}/commit`)
      .set("Cookie", userCookie)
      .send({ ...input, validationHash: validated.body.validationHash })
      .expect(200)
      .expect((response) => expect(response.body.createdCount).toBe(1));
  });

  it("moves EDIT to MANAGE without granting administrator permission management", async () => {
    await setPermissions([
      { tableId: tableAId, permission: "manage" },
      { tableId: tableBId, permission: "edit" },
    ]);
    await expectGrants([
      { tableId: tableAId, permission: "manage" },
      { tableId: tableBId, permission: "edit" },
    ]);

    await request(server()).get(`/api/tables/${tableAId}/records`).set("Cookie", userCookie).expect(200);
    await request(server()).get(`/api/tables/${tableAId}/imports/template`).set("Cookie", userCookie).expect(200);
    await previewCsv(userCookie, tableAId, "名称\r\nmanage-preview\r\n").expect(200);
    await request(server())
      .post(`/api/tables/${tableAId}/exports`)
      .set("Cookie", userCookie)
      .send({ format: "csv", scope: "table" })
      .expect(200);
    await request(server())
      .get(`/api/users/${userId}/permissions`)
      .set("Cookie", userCookie)
      .expect(403);
    await request(server())
      .put(`/api/users/${userId}/permissions`)
      .set("Cookie", userCookie)
      .send({ permissions: [{ tableId: tableAId, permission: "manage" }] })
      .expect(403);
  });

  it("moves MANAGE to NONE immediately, deletes the row, and leaves Table B isolated", async () => {
    await setPermissions([{ tableId: tableBId, permission: "edit" }]);
    await expectGrants([{ tableId: tableBId, permission: "edit" }]);
    await expect(
      prisma.tablePermission.findUnique({ where: { userId_tableId: { userId, tableId: tableAId } } }),
    ).resolves.toBeNull();

    // The same authenticated session observes revocation without an API restart or re-login.
    await request(server()).get(`/api/tables/${tableAId}/records`).set("Cookie", userCookie).expect(403);
    await request(server())
      .patch(`/api/records/${tableBRecordId}/cells/${tableBFieldId}`)
      .set("Cookie", userCookie)
      .send({ version: 2, value: "table-b-remains-editable" })
      .expect(200);
  });

  it("blocks direct privilege escalation and malformed targets without writes", async () => {
    const before = await prisma.tablePermission.findMany({ where: { userId } });
    await request(server())
      .put(`/api/users/${userId}/permissions`)
      .send({ permissions: [] })
      .expect(401);
    for (const targetId of [userId, otherUserId, randomUUID()]) {
      await request(server())
        .put(`/api/users/${targetId}/permissions`)
        .set("Cookie", userCookie)
        .send({ permissions: [{ tableId: tableAId, permission: "manage" }] })
        .expect(403);
    }
    await request(server())
      .put(`/api/users/${userId}/permissions`)
      .set("Cookie", userCookie)
      .send({ permissions: [{ tableId: randomUUID(), permission: "manage" }] })
      .expect(403);
    await request(server())
      .put(`/api/users/${randomUUID()}/permissions`)
      .set("Cookie", adminCookie)
      .send({ permissions: [] })
      .expect(404);
    await request(server())
      .put(`/api/users/${userId}/permissions`)
      .set("Cookie", adminCookie)
      .send({ permissions: [{ tableId: randomUUID(), permission: "edit" }] })
      .expect(404);
    expect(await prisma.tablePermission.findMany({ where: { userId } })).toEqual(before);
  });

  it("preserves implicit administrator access and records the VIEW to EDIT audit transition", async () => {
    expect(await prisma.tablePermission.count({ where: { userId: adminId } })).toBe(0);
    const matrix = await request(server())
      .get(`/api/users/${adminId}/permissions`)
      .set("Cookie", adminCookie)
      .expect(200);
    expect(matrix.body).toMatchObject({ implicitAdmin: true, permissions: [] });
    await request(server()).get(`/api/tables/${tableAId}/records`).set("Cookie", adminCookie).expect(200);
    await request(server()).get(`/api/users/${userId}/permissions`).set("Cookie", adminCookie).expect(200);

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: {
        userId: adminId,
        metadata: { path: ["eventType"], equals: "TABLE_PERMISSIONS_UPDATED" },
        beforeData: { path: ["permissions", "0", "permission"], equals: "view" },
        afterData: { path: ["permissions", "0", "permission"], equals: "edit" },
      },
      orderBy: { createdAt: "desc" },
    });
    expect(audit.action).toBe("UPDATE");
    expect(audit.createdAt.getTime()).toBeGreaterThan(0);
    expect(audit.metadata).toMatchObject({
      entityType: "table_permissions",
      eventType: "TABLE_PERMISSIONS_UPDATED",
      targetUserId: userId,
    });
    expect(audit.beforeData).toEqual(expect.objectContaining({
      permissions: expect.arrayContaining([
        expect.objectContaining({ tableId: tableAId, permission: "view" }),
      ]),
    }));
    expect(audit.afterData).toEqual(expect.objectContaining({
      permissions: expect.arrayContaining([
        expect.objectContaining({ tableId: tableAId, permission: "edit" }),
      ]),
    }));
  });
});
