import { randomUUID } from "node:crypto";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaPg } from "@prisma/adapter-pg";
import request, { type Response } from "supertest";

import { AppModule } from "../../src/app.module";
import { configureApp } from "../../src/app.setup";
import { PrismaClient } from "../../src/generated/prisma/client";

jest.setTimeout(180_000);
const prisma = new PrismaClient({ adapter: new PrismaPg(process.env.DATABASE_URL!) });
const suffix = randomUUID().replaceAll("-", "").slice(0, 8);

function cookie(response: Response): string {
  const values = response.headers["set-cookie"];
  if (!Array.isArray(values) || !values[0]) throw new Error("Missing session cookie");
  return values[0].split(";", 1)[0]!;
}

describe("Trash and audit Trash and Audit performance smoke", () => {
  let app: INestApplication;
  let adminCookie: string;
  let adminId: string;
  let tableId: string;
  let primaryFieldId: string;

  beforeAll(async () => {
    await prisma.$connect();
    const admin = await prisma.user.findFirstOrThrow({ where: { username: "admin" } });
    adminId = admin.id;
    await prisma.user.update({ where: { id: admin.id }, data: { mustChangePassword: false } });
    const table = await prisma.dataTable.create({ data: { name: `Trash and audit Perf ${suffix}`, createdById: admin.id } });
    const field = await prisma.dataField.create({ data: { tableId: table.id, name: "名称", fieldType: "text" } });
    await prisma.dataTable.update({ where: { id: table.id }, data: { primaryFieldId: field.id } });
    tableId = table.id; primaryFieldId = field.id;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication(); configureApp(app); await app.init();
    adminCookie = cookie(await request(app.getHttpServer()).post("/api/auth/login").send({ username: "admin", password: "admin" }).expect(200));
  });

  afterAll(async () => { if (app) await app.close(); await prisma.$disconnect(); });

  it("keeps 1k, 5k and 10k Trash pages bounded and server-filtered", async () => {
    let created = 0;
    for (const target of [1_000, 5_000, 10_000]) {
      const count = target - created;
      await prisma.record.createMany({ data: Array.from({ length: count }, (_, index) => ({ tableId, data: { [primaryFieldId]: `trash-${created + index}` }, deletedAt: new Date(Date.now() - (created + index) * 1000) })) });
      created = target;
      const startedAt = performance.now();
      const response = await request(app.getHttpServer()).get("/api/admin/trash").set("Cookie", adminCookie).query({ resourceType: "record", tableId, page: 1, pageSize: 100 }).expect(200);
      console.info(`[trash_audit-trash-perf] rows=${target} returned=${response.body.items.length} elapsed=${(performance.now() - startedAt).toFixed(1)}ms`);
      expect(response.body.items).toHaveLength(100);
      expect(response.body.total).toBe(target);
    }
    const searched = await request(app.getHttpServer()).get("/api/admin/trash").set("Cookie", adminCookie).query({ resourceType: "record", tableId, search: "trash-9999", pageSize: 100 }).expect(200);
    expect(searched.body.total).toBe(1);
  });

  it("paginates and filters 10k Audit rows in PostgreSQL", async () => {
    await prisma.auditLog.createMany({ data: Array.from({ length: 10_000 }, (_, index) => ({ userId: adminId, tableId, action: index % 2 === 0 ? "UPDATE" : "DELETE", metadata: { entityType: "record", resourceType: "record", displayName: `audit-${index}`, eventType: "PERF_EVENT" } })) });
    const firstStartedAt = performance.now();
    const first = await request(app.getHttpServer()).get("/api/admin/audit-logs").set("Cookie", adminCookie).query({ page: 1, pageSize: 100 }).expect(200);
    const firstElapsed = performance.now() - firstStartedAt;
    expect(first.body.items).toHaveLength(100); expect(first.body.total).toBeGreaterThanOrEqual(10_000);
    const filteredStartedAt = performance.now();
    const filtered = await request(app.getHttpServer()).get("/api/admin/audit-logs").set("Cookie", adminCookie).query({ action: "DELETE", resourceType: "record", tableId, pageSize: 100 }).expect(200);
    console.info(`[trash_audit-audit-perf] rows=10000 firstPage=${firstElapsed.toFixed(1)}ms filtered=${(performance.now() - filteredStartedAt).toFixed(1)}ms returned=${filtered.body.items.length}`);
    expect(filtered.body.items).toHaveLength(100); expect(filtered.body.total).toBe(5_000);
  });
});
