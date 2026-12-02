import { performance } from "node:perf_hooks";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaPg } from "@prisma/adapter-pg";
import request, { type Response } from "supertest";

import { AppModule } from "../../src/app.module";
import { configureApp } from "../../src/app.setup";
import { PrismaClient, type Prisma } from "../../src/generated/prisma/client";

jest.setTimeout(180_000);

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing Views View performance environment: ${name}`);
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

describe("Views 10k View Query performance smoke", () => {
  let app: INestApplication;
  let adminCookie: string;
  let adminId: string;
  let tableId: string;
  let nameFieldId: string;
  let amountFieldId: string;

  const server = () => app.getHttpServer();

  beforeAll(async () => {
    await prisma.$connect();
    const admin = await prisma.user.findFirstOrThrow({ where: { username: adminUsername, deletedAt: null } });
    adminId = admin.id;
    await prisma.user.update({ where: { id: adminId }, data: { mustChangePassword: false } });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    adminCookie = cookie(await request(server()).post("/api/auth/login").send({ username: adminUsername, password: adminPassword }).expect(200));
    const table = await request(server()).post("/api/tables").set("Cookie", adminCookie).send({ name: "Views Query Performance" }).expect(201);
    tableId = table.body.id as string;
    nameFieldId = table.body.primaryFieldId as string;
    const amount = await request(server()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie).send({ name: "Amount", fieldType: "number" }).expect(201);
    amountFieldId = amount.body.id as string;
    const rows: Prisma.RecordCreateManyInput[] = Array.from({ length: 10_000 }, (_, index) => ({
      tableId,
      data: { [nameFieldId]: `Query Record ${String(index).padStart(5, "0")}`, [amountFieldId]: index },
      createdById: adminId,
      updatedById: adminId,
    }));
    await prisma.record.createMany({ data: rows });
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it("keeps filtering, sorting, counting, and pagination server-side", async () => {
    const started = performance.now();
    const response = await request(server()).post(`/api/tables/${tableId}/records/query`).set("Cookie", adminCookie).send({
      search: "Query Record 09",
      filters: [{ fieldId: amountFieldId, operator: "greater_than_or_equal", value: 9000 }],
      sorts: [{ fieldId: amountFieldId, direction: "desc" }],
      limit: 200,
      offset: 0,
    }).expect(200);
    const elapsed = performance.now() - started;
    expect(response.body).toMatchObject({ total: 1000, limit: 200, offset: 0 });
    expect(response.body.items).toHaveLength(200);
    expect(response.body.items[0].data[amountFieldId]).toBe(9999);
    expect(response.body.items[199].data[amountFieldId]).toBe(9800);
    console.info(`[views-view-perf] records=10000 filtered=1000 returned=200 query=${elapsed.toFixed(1)}ms`);
  });
});
