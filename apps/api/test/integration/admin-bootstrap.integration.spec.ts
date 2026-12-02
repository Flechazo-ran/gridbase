import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaPg } from "@prisma/adapter-pg";
import request from "supertest";

import { AppModule } from "../../src/app.module";
import { configureApp } from "../../src/app.setup";
import { PrismaClient } from "../../src/generated/prisma/client";
import {
  bootstrapDefaultAdmin,
  DEFAULT_ADMIN_PASSWORD,
  DEFAULT_ADMIN_USERNAME,
} from "../../src/modules/auth/admin-bootstrap";
import { hashPassword, verifyPassword } from "../../src/modules/auth/auth.crypto";

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing Permission acceptance.3 integration environment: ${name}`);
  }
  return value;
}

const databaseUrl = requiredEnvironment("DATABASE_URL");
const prisma = new PrismaClient({ adapter: new PrismaPg(databaseUrl) });
const changedPassword = "Permission acceptance3ChangedPassword";

describe("Permission acceptance.3 default administrator bootstrap", () => {
  let app: INestApplication;

  const server = () => app.getHttpServer();

  async function clearUsers(): Promise<void> {
    const users = await prisma.user.findMany({
      where: {
        OR: [
          { username: DEFAULT_ADMIN_USERNAME },
          { username: { startsWith: "permissions3_" } },
        ],
      },
      select: { id: true },
    });
    const userIds = users.map((user) => user.id);
    if (userIds.length === 0) return;

    await prisma.authSession.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }

  beforeAll(async () => {
    await prisma.$connect();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
  });

  beforeEach(async () => {
    await clearUsers();
  });

  afterAll(async () => {
    await clearUsers();
    await app.close();
    await prisma.$disconnect();
  });

  it("creates admin/admin once and preserves a changed password across bootstrap", async () => {
    await expect(bootstrapDefaultAdmin(prisma)).resolves.toBe("created");
    const initialAdmin = await prisma.user.findFirstOrThrow({
      where: { isAdmin: true, status: "active", deletedAt: null },
    });

    expect(initialAdmin).toMatchObject({
      username: DEFAULT_ADMIN_USERNAME,
      isAdmin: true,
      status: "active",
      mustChangePassword: false,
    });
    expect(initialAdmin.passwordHash).toMatch(/^\$argon2id\$/);
    expect(initialAdmin.passwordHash).not.toBe(DEFAULT_ADMIN_PASSWORD);
    await expect(
      verifyPassword(initialAdmin.passwordHash, DEFAULT_ADMIN_PASSWORD),
    ).resolves.toBe(true);

    const login = await request(server())
      .post("/api/auth/login")
      .send({ username: DEFAULT_ADMIN_USERNAME, password: DEFAULT_ADMIN_PASSWORD })
      .expect(200);
    const setCookie = login.headers["set-cookie"];
    if (!Array.isArray(setCookie) || typeof setCookie[0] !== "string") {
      throw new Error("Expected a login session cookie");
    }
    const cookie = setCookie[0].split(";", 1)[0]!;

    await request(server())
      .post("/api/auth/change-password")
      .set("Cookie", cookie)
      .send({
        currentPassword: DEFAULT_ADMIN_PASSWORD,
        newPassword: changedPassword,
      })
      .expect(200);

    const changed = await prisma.user.findUniqueOrThrow({
      where: { id: initialAdmin.id },
    });
    const changedHash = changed.passwordHash;

    await app.close();
    await expect(bootstrapDefaultAdmin(prisma)).resolves.toBe("unchanged");
    const restartedModule = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = restartedModule.createNestApplication();
    configureApp(app);
    await app.init();

    const afterRestart = await prisma.user.findUniqueOrThrow({
      where: { id: initialAdmin.id },
    });
    expect(afterRestart.passwordHash).toBe(changedHash);

    await request(server())
      .post("/api/auth/login")
      .send({ username: DEFAULT_ADMIN_USERNAME, password: DEFAULT_ADMIN_PASSWORD })
      .expect(401)
      .expect({
        code: "INVALID_CREDENTIALS",
        message: "用户名或密码错误",
        details: {},
      });
    await request(server())
      .post("/api/auth/login")
      .send({ username: DEFAULT_ADMIN_USERNAME, password: changedPassword })
      .expect(200);
  });

  it("does not create admin after an administrator is renamed", async () => {
    await bootstrapDefaultAdmin(prisma);
    const admin = await prisma.user.findFirstOrThrow({
      where: { isAdmin: true, status: "active", deletedAt: null },
    });
    await prisma.user.update({
      where: { id: admin.id },
      data: { username: "permissions3_renamed_admin" },
    });

    await expect(bootstrapDefaultAdmin(prisma)).resolves.toBe("unchanged");
    await expect(
      prisma.user.count({ where: { isAdmin: true, status: "active", deletedAt: null } }),
    ).resolves.toBe(1);
    await expect(
      prisma.user.count({ where: { username: DEFAULT_ADMIN_USERNAME } }),
    ).resolves.toBe(0);
  });

  it("creates admin when ordinary users exist but no administrator does", async () => {
    await prisma.user.create({
      data: {
        username: "permissions3_ordinary",
        displayName: "Permission acceptance.3 Ordinary User",
        passwordHash: await hashPassword("Permission acceptance3OrdinaryPassword"),
        status: "active",
        mustChangePassword: false,
      },
    });

    await expect(bootstrapDefaultAdmin(prisma)).resolves.toBe("created");
    await expect(prisma.user.count({ where: { deletedAt: null } })).resolves.toBe(2);
    await expect(
      prisma.user.count({ where: { isAdmin: true, status: "active", deletedAt: null } }),
    ).resolves.toBe(1);
  });

  it("leaves multiple existing administrators unchanged", async () => {
    const passwordHash = await hashPassword("Permission acceptance3ExistingAdminPassword");
    await prisma.user.createMany({
      data: [
        {
          username: "permissions3_admin_a",
          displayName: "Permission acceptance.3 Admin A",
          passwordHash,
          isAdmin: true,
          status: "active",
          mustChangePassword: false,
        },
        {
          username: "permissions3_admin_b",
          displayName: "Permission acceptance.3 Admin B",
          passwordHash,
          isAdmin: true,
          status: "active",
          mustChangePassword: false,
        },
      ],
    });

    await expect(bootstrapDefaultAdmin(prisma)).resolves.toBe("unchanged");
    await expect(
      prisma.user.count({ where: { isAdmin: true, deletedAt: null } }),
    ).resolves.toBe(2);
    await expect(
      prisma.user.count({ where: { username: DEFAULT_ADMIN_USERNAME } }),
    ).resolves.toBe(0);
  });
});
