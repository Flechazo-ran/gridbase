import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaPg } from "@prisma/adapter-pg";
import request, { type Response } from "supertest";

import { AppModule } from "../../src/app.module";
import { configureApp } from "../../src/app.setup";
import { PrismaClient, type Prisma } from "../../src/generated/prisma/client";
import { ComputedFieldsRepository } from "../../src/modules/computed/computed-fields.repository";
import { FormulaEvaluationService } from "../../src/modules/formulas/formula-evaluation.service";

jest.setTimeout(240_000);

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing Computed fields performance environment: ${name}`);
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

describe("Computed fields computed page materialization smoke", () => {
  let app: INestApplication;
  let adminId: string;
  let adminCookie: string;
  let sourceTableId: string;
  let targetTableId: string;
  let sourcePrimaryId: string;
  let targetPrimaryId: string;
  let targetNumberId: string;
  let targetFormulaId: string;
  let relationId: string;
  let lookupId: string;
  let rollupId: string;
  let inserted = 0;
  const targetIds = Array.from({ length: 200 }, () => randomUUID());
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
    const source = await request(server()).post("/api/tables").set("Cookie", adminCookie).send({ name: "Computed fields Perf Source" }).expect(201);
    const target = await request(server()).post("/api/tables").set("Cookie", adminCookie).send({ name: "Computed fields Perf Target" }).expect(201);
    sourceTableId = source.body.id as string;
    targetTableId = target.body.id as string;
    sourcePrimaryId = source.body.primaryFieldId as string;
    targetPrimaryId = target.body.primaryFieldId as string;
    targetNumberId = (await request(server()).post(`/api/tables/${targetTableId}/fields`).set("Cookie", adminCookie).send({ name: "Value", fieldType: "number" }).expect(201)).body.id as string;
    targetFormulaId = (await request(server()).post(`/api/tables/${targetTableId}/fields`).set("Cookie", adminCookie).send({ name: "Calculated", fieldType: "formula", config: { expression: `FIELD("${targetNumberId}") * 2`, resultType: "number" } }).expect(201)).body.id as string;
    relationId = (await request(server()).post(`/api/tables/${sourceTableId}/fields`).set("Cookie", adminCookie).send({ name: "Targets", fieldType: "relation", config: { targetTableId, multiple: true } }).expect(201)).body.id as string;
    lookupId = (await request(server()).post(`/api/tables/${sourceTableId}/fields`).set("Cookie", adminCookie).send({ name: "Lookup", fieldType: "lookup", config: { relationFieldId: relationId, targetFieldId: targetFormulaId } }).expect(201)).body.id as string;
    rollupId = (await request(server()).post(`/api/tables/${sourceTableId}/fields`).set("Cookie", adminCookie).send({ name: "Rollup", fieldType: "rollup", config: { relationFieldId: relationId, targetFieldId: targetNumberId, aggregation: "sum" } }).expect(201)).body.id as string;
    await prisma.record.createMany({
      data: targetIds.map((id, index) => ({
        id, tableId: targetTableId, data: { [targetPrimaryId]: `Target ${index}`, [targetNumberId]: index + 1 }, createdById: adminId, updatedById: adminId,
      })),
    });
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  async function insertUntil(target: number): Promise<void> {
    while (inserted < target) {
      const count = Math.min(1_000, target - inserted);
      const sourceRows: Prisma.RecordCreateManyInput[] = Array.from({ length: count }, (_, index) => {
        const ordinal = inserted + index;
        return { id: randomUUID(), tableId: sourceTableId, data: { [sourcePrimaryId]: `Source ${ordinal}` }, createdById: adminId, updatedById: adminId };
      });
      await prisma.record.createMany({ data: sourceRows });
      await prisma.recordRelation.createMany({
        data: sourceRows.flatMap((row, index) => [
          { sourceRecordId: row.id!, sourceFieldId: relationId, targetRecordId: targetIds[(inserted + index) % targetIds.length]!, position: 0 },
          { sourceRecordId: row.id!, sourceFieldId: relationId, targetRecordId: targetIds[(inserted + index + 1) % targetIds.length]!, position: 1 },
        ]),
      });
      inserted += count;
    }
  }

  it("loads and computes only each 200-row page at 1k, 5k, and 10k without N+1", async () => {
    const edgeSpy = jest.spyOn(ComputedFieldsRepository.prototype, "listEdges");
    const recordSpy = jest.spyOn(ComputedFieldsRepository.prototype, "findRecords");
    const fieldSpy = jest.spyOn(ComputedFieldsRepository.prototype, "listFields");
    const formulaSpy = jest.spyOn(FormulaEvaluationService.prototype, "materialize");
    for (const [index, target] of [1_000, 5_000, 10_000].entries()) {
      await insertUntil(target);
      const started = performance.now();
      const response = await request(server()).get(`/api/tables/${sourceTableId}/records?limit=200&offset=0`).set("Cookie", adminCookie).expect(200);
      const elapsed = performance.now() - started;
      expect(response.body).toMatchObject({ total: target, limit: 200, offset: 0 });
      expect(response.body.items).toHaveLength(200);
      expect(response.body.items[0].data).toHaveProperty(lookupId);
      expect(response.body.items[0].data).toHaveProperty(rollupId);
      expect(edgeSpy).toHaveBeenCalledTimes(index + 1);
      expect(recordSpy).toHaveBeenCalledTimes(index + 1);
      expect(fieldSpy).toHaveBeenCalledTimes(index + 1);
      const targetFormulaCalls = formulaSpy.mock.calls.filter(([, fields]) =>
        fields.some((field) => field.id === targetFormulaId),
      );
      expect(targetFormulaCalls).toHaveLength(index + 1);
      expect(edgeSpy.mock.calls.at(-1)?.[0]).toHaveLength(200);
      console.info(`[computed-computed-perf] records=${target} returned=200 elapsed=${elapsed.toFixed(1)}ms sourcePage=200`);
    }
  });
});
