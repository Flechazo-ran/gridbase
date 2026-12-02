import { performance } from "node:perf_hooks";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaPg } from "@prisma/adapter-pg";
import request, { type Response } from "supertest";

import { AppModule } from "../../src/app.module";
import { configureApp } from "../../src/app.setup";
import { PrismaClient, type Prisma } from "../../src/generated/prisma/client";

jest.setTimeout(120_000);

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing Relations relation performance environment: ${name}`);
  return value;
}

const databaseUrl = requiredEnvironment("DATABASE_URL");
const adminUsername = "admin";
const adminPassword = "admin";
const prisma = new PrismaClient({ adapter: new PrismaPg(databaseUrl) });

function cookie(response: Response): string {
  const values = response.headers["set-cookie"];
  if (!Array.isArray(values) || !values[0]) throw new Error("Missing session cookie");
  return values[0].split(";", 1)[0]!;
}

describe("Relations 10k Relation Picker performance smoke", () => {
  let app: INestApplication;
  let adminId: string;
  let adminCookie: string;
  let targetTableId: string;
  let sourceTableId: string;
  let targetPrimaryFieldId: string;
  let relationFieldId: string;

  const server = () => app.getHttpServer();

  beforeAll(async () => {
    await prisma.$connect();
    const admin = await prisma.user.findFirstOrThrow({
      where: { username: adminUsername, deletedAt: null },
    });
    adminId = admin.id;
    await prisma.user.update({ where: { id: adminId }, data: { mustChangePassword: false } });

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    adminCookie = cookie(
      await request(server())
        .post("/api/auth/login")
        .send({ username: adminUsername, password: adminPassword })
        .expect(200),
    );

    const target = await request(server())
      .post("/api/tables")
      .set("Cookie", adminCookie)
      .send({ name: "Relations Relation Performance Target" })
      .expect(201);
    const source = await request(server())
      .post("/api/tables")
      .set("Cookie", adminCookie)
      .send({ name: "Relations Relation Performance Source" })
      .expect(201);
    targetTableId = target.body.id as string;
    sourceTableId = source.body.id as string;
    targetPrimaryFieldId = target.body.primaryFieldId as string;

    const relation = await request(server())
      .post(`/api/tables/${sourceTableId}/fields`)
      .set("Cookie", adminCookie)
      .send({
        name: "Related Records",
        fieldType: "relation",
        config: { targetTableId, multiple: false },
      })
      .expect(201);
    relationFieldId = relation.body.id as string;

    const rows: Prisma.RecordCreateManyInput[] = Array.from({ length: 10_000 }, (_, index) => ({
      tableId: targetTableId,
      data: { [targetPrimaryFieldId]: `Relation Target ${String(index + 1).padStart(5, "0")}` },
      createdById: adminId,
      updatedById: adminId,
    }));
    await prisma.record.createMany({ data: rows });
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it("returns bounded pages and server-side search without loading all 10k targets", async () => {
    const firstPageStarted = performance.now();
    const firstPage = await request(server())
      .get(`/api/fields/${relationFieldId}/relation-options?limit=100&offset=0`)
      .set("Cookie", adminCookie)
      .expect(200);
    const firstPageMs = performance.now() - firstPageStarted;
    expect(firstPage.body).toMatchObject({ total: 10_000, limit: 100, offset: 0 });
    expect(firstPage.body.items).toHaveLength(100);
    expect(firstPage.body.items[0]).toMatchObject({ isDeleted: false });
    expect(firstPage.body.items.every((item: { recordId: string; label: string }) =>
      item.recordId && /^Relation Target \d{5}$/.test(item.label))).toBe(true);

    const searchStarted = performance.now();
    const search = await request(server())
      .get(`/api/fields/${relationFieldId}/relation-options?search=09999&limit=100&offset=0`)
      .set("Cookie", adminCookie)
      .expect(200);
    const searchMs = performance.now() - searchStarted;
    expect(search.body).toMatchObject({ total: 1, limit: 100, offset: 0 });
    expect(search.body.items).toHaveLength(1);
    expect(search.body.items[0].label).toBe("Relation Target 09999");

    await request(server())
      .get(`/api/fields/${relationFieldId}/relation-options?limit=101`)
      .set("Cookie", adminCookie)
      .expect(400);

    console.info(
      `[relations-relation-perf] targets=10000 firstPage=${firstPageMs.toFixed(1)}ms ` +
        `search=${searchMs.toFixed(1)}ms returned=100`,
    );
  });
});
