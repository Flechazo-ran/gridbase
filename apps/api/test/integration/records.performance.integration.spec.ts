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
  if (!value) throw new Error(`Missing Data grid performance environment: ${name}`);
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

describe("Data grid 10k Record performance smoke", () => {
  let app: INestApplication;
  let adminId: string;
  let adminCookie: string;
  let tableId: string;
  let primaryFieldId: string;
  let inserted = 0;

  const server = () => app.getHttpServer();

  beforeAll(async () => {
    await prisma.$connect();
    const admin = await prisma.user.findFirstOrThrow({
      where: { username: adminUsername, deletedAt: null },
    });
    adminId = admin.id;
    await prisma.user.update({
      where: { id: adminId },
      data: { mustChangePassword: false },
    });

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
    const table = await request(server())
      .post("/api/tables")
      .set("Cookie", adminCookie)
      .send({ name: "Data grid Performance Table" })
      .expect(201);
    tableId = table.body.id as string;
    primaryFieldId = table.body.primaryFieldId as string;
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  async function insertUntil(target: number): Promise<void> {
    const chunkSize = 1_000;
    while (inserted < target) {
      const count = Math.min(chunkSize, target - inserted);
      const rows: Prisma.RecordCreateManyInput[] = Array.from({ length: count }, (_, index) => {
        const ordinal = inserted + index + 1;
        return {
          tableId,
          data: { [primaryFieldId]: `Perf Record ${ordinal}` },
          createdById: adminId,
          updatedById: adminId,
        };
      });
      await prisma.record.createMany({ data: rows });
      inserted += count;
    }
  }

  it.each([1_000, 5_000, 10_000])(
    "loads a 200-row first page and searches at %i records",
    async (target) => {
      await insertUntil(target);

      const listStarted = performance.now();
      const list = await request(server())
        .get(`/api/tables/${tableId}/records?limit=200&offset=0`)
        .set("Cookie", adminCookie)
        .expect(200);
      const listMs = performance.now() - listStarted;
      expect(list.body).toMatchObject({ total: target, limit: 200, offset: 0 });
      expect(list.body.items).toHaveLength(200);

      const searchStarted = performance.now();
      const search = await request(server())
        .get(`/api/tables/${tableId}/records?limit=200&offset=0&search=${target}`)
        .set("Cookie", adminCookie)
        .expect(200);
      const searchMs = performance.now() - searchStarted;
      expect(search.body.total).toBeGreaterThan(0);
      expect(search.body.items.length).toBeLessThanOrEqual(200);

      console.info(
        `[grid-perf] records=${target} firstPage=${listMs.toFixed(1)}ms ` +
          `search=${searchMs.toFixed(1)}ms loadedRows=${list.body.items.length}`,
      );
    },
  );
});
