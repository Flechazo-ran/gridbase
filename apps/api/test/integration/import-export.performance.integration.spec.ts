import { performance } from "node:perf_hooks";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaPg } from "@prisma/adapter-pg";
import ExcelJS from "exceljs";
import request, { type Response } from "supertest";

import { AppModule } from "../../src/app.module";
import { configureApp } from "../../src/app.setup";
import { PrismaClient } from "../../src/generated/prisma/client";
import { EXPORT_PAGE_SIZE } from "../../src/modules/import-export/import-export.constants";
import { ImportExportRepository } from "../../src/modules/import-export/import-export.repository";
import { RecordQueryService } from "../../src/modules/views/record-query.service";

jest.setTimeout(300_000);

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing Import and export performance environment: ${name}`);
  return value;
}

function sessionCookie(response: Response): string {
  const values = response.headers["set-cookie"];
  if (!Array.isArray(values) || !values[0]) throw new Error("Missing session cookie");
  return values[0].split(";", 1)[0]!;
}

function binaryParser(
  response: NodeJS.ReadableStream,
  callback: (error: Error | null, body?: Buffer) => void,
): void {
  const chunks: Buffer[] = [];
  response.on("data", (chunk: Buffer) => chunks.push(chunk));
  response.on("end", () => callback(null, Buffer.concat(chunks)));
  response.on("error", callback);
}

async function measured<T>(operation: () => Promise<T>): Promise<{ value: T; elapsedMs: number }> {
  const started = performance.now();
  const value = await operation();
  return { value, elapsedMs: performance.now() - started };
}

const databaseUrl = required("DATABASE_URL");
const adminUsername = "admin";
const adminPassword = "admin";
const prisma = new PrismaClient({ adapter: new PrismaPg(databaseUrl) });

describe("Import and export import/export performance", () => {
  let app: INestApplication;
  let adminCookie: string;
  let repository: ImportExportRepository;
  let queryService: RecordQueryService;

  const server = () => app.getHttpServer();

  beforeAll(async () => {
    await prisma.$connect();
    const admin = await prisma.user.findFirstOrThrow({ where: { username: adminUsername, deletedAt: null } });
    await prisma.user.update({ where: { id: admin.id }, data: { mustChangePassword: false } });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    repository = app.get(ImportExportRepository);
    queryService = app.get(RecordQueryService);
    adminCookie = sessionCookie(await request(server()).post("/api/auth/login")
      .send({ username: adminUsername, password: adminPassword }).expect(200));
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it.each([1_000, 5_000, 10_000])(
    "imports and exports %i rows with bounded batch queries",
    async (rowCount) => {
      const target = await request(server()).post("/api/tables").set("Cookie", adminCookie)
        .send({ name: `Import and export Perf Target ${rowCount}` }).expect(201);
      const targetTableId = target.body.id as string;
      const targetPrimaryFieldId = target.body.primaryFieldId as string;
      await request(server()).post(`/api/tables/${targetTableId}/records`).set("Cookie", adminCookie)
        .send({ data: { [targetPrimaryFieldId]: "目标" } }).expect(201);

      const source = await request(server()).post("/api/tables").set("Cookie", adminCookie)
        .send({ name: `Import and export Perf Source ${rowCount}` }).expect(201);
      const tableId = source.body.id as string;
      const nameFieldId = source.body.primaryFieldId as string;
      const createField = async (name: string, fieldType: string, config: Record<string, unknown> = {}) => (
        await request(server()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie)
          .send({ name, fieldType, config }).expect(201)
      ).body.id as string;
      const numberFieldId = await createField("数量", "number", { precision: 0 });
      const currencyFieldId = await createField("金额", "currency", { currency: "CNY", precision: 2 });
      const selectFieldId = await createField("状态", "single_select");
      const relationFieldId = await createField("关联", "relation", { targetTableId, multiple: false });
      await request(server()).post(`/api/fields/${selectFieldId}/options`).set("Cookie", adminCookie)
        .send({ label: "有效", color: "green" }).expect(201);

      const csv = [
        "名称,数量,金额,状态,关联",
        ...Array.from({ length: rowCount }, (_, index) =>
          `记录 ${index + 1},${index + 1},${(index / 100).toFixed(2)},有效,目标`),
      ].join("\r\n");
      const preview = await measured(() => request(server())
        .post(`/api/tables/${tableId}/imports/preview`)
        .set("Cookie", adminCookie)
        .attach("file", Buffer.from(csv), { filename: `perf-${rowCount}.csv`, contentType: "text/csv" })
        .expect(200));
      const importSessionId = preview.value.body.importSessionId as string;
      const input = {
        headerRow: 1,
        encoding: "utf-8",
        delimiter: "comma",
        mappings: [nameFieldId, numberFieldId, currencyFieldId, selectFieldId, relationFieldId]
          .map((targetFieldId, sourceColumnIndex) => ({ sourceColumnIndex, targetFieldId })),
      };

      const recordDataSpy = jest.spyOn(repository, "listActiveRecordData");
      const fieldSpy = jest.spyOn(repository, "listActiveFields");
      const validation = await measured(() => request(server())
        .post(`/api/tables/${tableId}/imports/${importSessionId}/validate`)
        .set("Cookie", adminCookie)
        .send(input)
        .expect(200));
      expect(validation.value.body).toMatchObject({
        dataRows: rowCount,
        validRows: rowCount,
        errorCount: 0,
        canCommit: true,
      });
      const commit = await measured(() => request(server())
        .post(`/api/tables/${tableId}/imports/${importSessionId}/commit`)
        .set("Cookie", adminCookie)
        .send({ ...input, validationHash: validation.value.body.validationHash })
        .expect(200));
      expect(commit.value.body.createdCount).toBe(rowCount);
      expect(recordDataSpy.mock.calls.length).toBeLessThanOrEqual(2);
      expect(fieldSpy.mock.calls.length).toBeLessThanOrEqual(6);
      recordDataSpy.mockRestore();
      fieldSpy.mockRestore();
      expect(await prisma.record.count({ where: { tableId, deletedAt: null } })).toBe(rowCount);

      const querySpy = jest.spyOn(queryService, "queryPage");
      const csvExport = await measured(() => request(server())
        .post(`/api/tables/${tableId}/exports`)
        .set("Cookie", adminCookie)
        .send({ format: "csv", scope: "table" })
        .buffer(true)
        .parse(binaryParser as never)
        .expect(200));
      const csvPageCalls = querySpy.mock.calls.length;
      expect(csvExport.value.headers["x-export-row-count"]).toBe(String(rowCount));
      expect(csvPageCalls).toBe(Math.ceil(rowCount / EXPORT_PAGE_SIZE));
      expect(querySpy.mock.calls.every((call) => call[1].limit === EXPORT_PAGE_SIZE)).toBe(true);
      querySpy.mockClear();

      const xlsxExport = await measured(() => request(server())
        .post(`/api/tables/${tableId}/exports`)
        .set("Cookie", adminCookie)
        .send({ format: "xlsx", scope: "table" })
        .buffer(true)
        .parse(binaryParser as never)
        .expect(200));
      const xlsxPageCalls = querySpy.mock.calls.length;
      expect(xlsxPageCalls).toBe(Math.ceil(rowCount / EXPORT_PAGE_SIZE));
      expect(querySpy.mock.calls.every((call) => call[1].limit === EXPORT_PAGE_SIZE)).toBe(true);
      querySpy.mockRestore();
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(xlsxExport.value.body as never);
      expect(workbook.worksheets[0]?.actualRowCount).toBe(rowCount + 1);

      console.info([
        `[import_export-perf] rows=${rowCount}`,
        `preview=${preview.elapsedMs.toFixed(1)}ms`,
        `validate=${validation.elapsedMs.toFixed(1)}ms`,
        `commit=${commit.elapsedMs.toFixed(1)}ms`,
        `csv=${csvExport.elapsedMs.toFixed(1)}ms/${csvPageCalls}pages`,
        `xlsx=${xlsxExport.elapsedMs.toFixed(1)}ms/${xlsxPageCalls}pages`,
      ].join(" "));
    },
  );
});
