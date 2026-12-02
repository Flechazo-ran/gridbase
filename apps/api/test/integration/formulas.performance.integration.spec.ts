import { performance } from "node:perf_hooks";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaPg } from "@prisma/adapter-pg";
import request, { type Response } from "supertest";

import { AppModule } from "../../src/app.module";
import { configureApp } from "../../src/app.setup";
import { PrismaClient, type Prisma } from "../../src/generated/prisma/client";
import { FormulaEvaluationService } from "../../src/modules/formulas/formula-evaluation.service";

jest.setTimeout(180_000);

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing Formulas performance environment: ${name}`);
  return value;
}

const databaseUrl = required("DATABASE_URL");
const adminUsername = "admin";
const adminPassword = "admin";
const prisma = new PrismaClient({ adapter: new PrismaPg(databaseUrl) });

function cookie(response: Response): string {
  const values = response.headers["set-cookie"];
  if (!Array.isArray(values) || !values[0]) throw new Error("Missing session cookie");
  return values[0].split(";", 1)[0]!;
}

describe("Formulas Formula materialization smoke", () => {
  let app: INestApplication;
  let adminId: string;
  let adminCookie: string;
  let tableId: string;
  let primaryFieldId: string;
  let aFieldId: string;
  let bFieldId: string;
  let formulaOneId: string;
  let formulaTwoId: string;
  let formulaThreeId: string;
  let inserted = 0;
  const server = () => app.getHttpServer();
  const ref = (id: string): string => `FIELD("${id}")`;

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
    const table = await request(server()).post("/api/tables").set("Cookie", adminCookie).send({ name: "Formulas Performance Table" }).expect(201);
    tableId = table.body.id as string;
    primaryFieldId = table.body.primaryFieldId as string;
    aFieldId = (await request(server()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie).send({ name: "A", fieldType: "number" }).expect(201)).body.id as string;
    bFieldId = (await request(server()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie).send({ name: "B", fieldType: "number" }).expect(201)).body.id as string;
    formulaOneId = (await request(server()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie).send({ name: "F1", fieldType: "formula", config: { expression: `${ref(aFieldId)} * ${ref(bFieldId)}`, resultType: "number" } }).expect(201)).body.id as string;
    formulaTwoId = (await request(server()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie).send({ name: "F2", fieldType: "formula", config: { expression: `${ref(formulaOneId)} * 0.9`, resultType: "number" } }).expect(201)).body.id as string;
    formulaThreeId = (await request(server()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie).send({ name: "F3", fieldType: "formula", config: { expression: `IF(${ref(aFieldId)} > 50, "HIGH", "LOW")`, resultType: "text" } }).expect(201)).body.id as string;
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
        return { tableId, data: { [primaryFieldId]: `Performance ${ordinal}`, [aFieldId]: ordinal % 100, [bFieldId]: 2 }, createdById: adminId, updatedById: adminId };
      });
      await prisma.record.createMany({ data: rows });
      inserted += count;
    }
  }

  it("materializes only the paginated page at 1k, 5k, and 10k", async () => {
    const spy = jest.spyOn(FormulaEvaluationService.prototype, "materialize");
    for (const target of [1_000, 5_000, 10_000]) {
      await insertUntil(target);
      const started = performance.now();
      const response = await request(server()).get(`/api/tables/${tableId}/records?limit=200&offset=0`).set("Cookie", adminCookie).expect(200);
      const elapsed = performance.now() - started;
      const materializedRows = spy.mock.calls.at(-1)?.[0].length;
      expect(response.body).toMatchObject({ total: target, limit: 200, offset: 0 });
      expect(response.body.items).toHaveLength(200);
      expect(spy).toHaveBeenCalledTimes(target === 1_000 ? 1 : target === 5_000 ? 2 : 3);
      expect(materializedRows).toBe(200);
      expect(response.body.items[0].data).toHaveProperty(formulaOneId);
      expect(response.body.items[0].data).toHaveProperty(formulaTwoId);
      expect(response.body.items[0].data).toHaveProperty(formulaThreeId);
      console.info(`[formulas-formula-perf] records=${target} returned=200 elapsed=${elapsed.toFixed(1)}ms materializedRows=${materializedRows}`);
    }
    spy.mockRestore();
  });
});
