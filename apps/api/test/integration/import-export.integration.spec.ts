import { randomUUID } from "node:crypto";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaPg } from "@prisma/adapter-pg";
import ExcelJS from "exceljs";
import request, { type Response } from "supertest";

import { AppModule } from "../../src/app.module";
import { configureApp } from "../../src/app.setup";
import { PrismaClient } from "../../src/generated/prisma/client";
import { hashPassword } from "../../src/modules/auth/auth.crypto";
import { MAX_IMPORT_FILE_BYTES } from "../../src/modules/import-export/import-export.constants";

jest.setTimeout(180_000);

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing Import and export integration environment: ${name}`);
  return value;
}

function cookie(response: Response): string {
  const values = response.headers["set-cookie"];
  if (!Array.isArray(values) || !values[0]) throw new Error("Missing session cookie");
  return values[0].split(";", 1)[0]!;
}

function binaryParser(response: NodeJS.ReadableStream, callback: (error: Error | null, body?: Buffer) => void): void {
  const chunks: Buffer[] = [];
  response.on("data", (chunk: Buffer) => chunks.push(chunk));
  response.on("end", () => callback(null, Buffer.concat(chunks)));
  response.on("error", callback);
}

const databaseUrl = required("DATABASE_URL");
const adminUsername = "admin";
const adminPassword = "admin";
const prisma = new PrismaClient({ adapter: new PrismaPg(databaseUrl) });
const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
const userPassword = `Import and export-${randomUUID()}`;

describe("Import and export import/export integration", () => {
  let app: INestApplication;
  let adminCookie: string;
  const cookies: Record<string, string> = {};
  const userIds: Record<string, string> = {};
  let tableId: string;
  let targetTableId: string;
  let nameFieldId: string;
  let numberFieldId: string;
  let currencyFieldId: string;
  let dateFieldId: string;
  let checkboxFieldId: string;
  let selectFieldId: string;
  let multiFieldId: string;
  let relationFieldId: string;
  let formulaFieldId: string;
  let pendingOptionId: string;
  let redOptionId: string;
  let blueOptionId: string;
  let alphaTargetId: string;

  const server = () => app.getHttpServer();

  async function login(username: string, password: string): Promise<string> {
    return cookie(await request(server()).post("/api/auth/login").send({ username, password }).expect(200));
  }

  async function createUser(kind: "view" | "edit" | "manage"): Promise<void> {
    const user = await prisma.user.create({
      data: {
        username: `import_export_${kind}_${suffix}`,
        displayName: `Import and export ${kind}`,
        passwordHash: await hashPassword(userPassword),
        mustChangePassword: false,
      },
    });
    userIds[kind] = user.id;
    await prisma.tablePermission.create({ data: { userId: user.id, tableId, permission: kind } });
    if (kind === "manage") {
      await prisma.tablePermission.create({ data: { userId: user.id, tableId: targetTableId, permission: "view" } });
    }
    cookies[kind] = await login(user.username, userPassword);
  }

  function previewCsv(authCookie: string, text: string, filename = "records.csv") {
    return request(server())
      .post(`/api/tables/${tableId}/imports/preview`)
      .set("Cookie", authCookie)
      .field("encoding", "auto")
      .field("delimiter", "auto")
      .attach("file", Buffer.from(`\ufeff${text}`), { filename, contentType: "text/csv" });
  }

  function mappings(headers: string[]): Array<{ sourceColumnIndex: number; targetFieldId: string }> {
    const fieldIds: Record<string, string> = {
      名称: nameFieldId,
      数量: numberFieldId,
      金额: currencyFieldId,
      日期: dateFieldId,
      有效: checkboxFieldId,
      状态: selectFieldId,
      标签: multiFieldId,
      关联: relationFieldId,
      计算: formulaFieldId,
    };
    return headers.map((header, sourceColumnIndex) => ({ sourceColumnIndex, targetFieldId: fieldIds[header]! }));
  }

  beforeAll(async () => {
    await prisma.$connect();
    const admin = await prisma.user.findFirstOrThrow({ where: { username: adminUsername, deletedAt: null } });
    await prisma.user.update({ where: { id: admin.id }, data: { mustChangePassword: false } });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    adminCookie = await login(adminUsername, adminPassword);

    const source = await request(server()).post("/api/tables").set("Cookie", adminCookie)
      .send({ name: `Import and export Source ${suffix}` }).expect(201);
    tableId = source.body.id as string;
    nameFieldId = source.body.primaryFieldId as string;
    await request(server()).patch(`/api/fields/${nameFieldId}`).set("Cookie", adminCookie)
      .send({ required: true }).expect(200);
    const target = await request(server()).post("/api/tables").set("Cookie", adminCookie)
      .send({ name: `Import and export Target ${suffix}` }).expect(201);
    targetTableId = target.body.id as string;
    const targetPrimaryId = target.body.primaryFieldId as string;

    const createField = async (name: string, fieldType: string, config?: Record<string, unknown>) => (
      await request(server()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie)
        .send({ name, fieldType, ...(config ? { config } : {}) }).expect(201)
    ).body.id as string;
    numberFieldId = await createField("数量", "number", { precision: 0 });
    await request(server()).patch(`/api/fields/${numberFieldId}`).set("Cookie", adminCookie)
      .send({ uniqueValue: true }).expect(200);
    currencyFieldId = await createField("金额", "currency", { currency: "CNY", precision: 2 });
    dateFieldId = await createField("日期", "date", { includeTime: false, format: "YYYY-MM-DD" });
    checkboxFieldId = await createField("有效", "checkbox");
    selectFieldId = await createField("状态", "single_select");
    multiFieldId = await createField("标签", "multi_select");
    relationFieldId = await createField("关联", "relation", { targetTableId, multiple: false });
    formulaFieldId = await createField("计算", "formula", {
      expression: `FIELD("${numberFieldId}") * 2`,
      resultType: "number",
      precision: 0,
    });
    pendingOptionId = (await request(server()).post(`/api/fields/${selectFieldId}/options`)
      .set("Cookie", adminCookie).send({ label: "待处理", color: "blue" }).expect(201)).body.id as string;
    redOptionId = (await request(server()).post(`/api/fields/${multiFieldId}/options`)
      .set("Cookie", adminCookie).send({ label: "红", color: "red" }).expect(201)).body.id as string;
    blueOptionId = (await request(server()).post(`/api/fields/${multiFieldId}/options`)
      .set("Cookie", adminCookie).send({ label: "蓝", color: "blue" }).expect(201)).body.id as string;

    alphaTargetId = (await request(server()).post(`/api/tables/${targetTableId}/records`).set("Cookie", adminCookie)
      .send({ data: { [targetPrimaryId]: "Alpha" } }).expect(201)).body.id as string;
    for (let index = 0; index < 2; index += 1) {
      await request(server()).post(`/api/tables/${targetTableId}/records`).set("Cookie", adminCookie)
        .send({ data: { [targetPrimaryId]: "Duplicate" } }).expect(201);
    }
    await createUser("view");
    await createUser("edit");
    await createUser("manage");
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it("allows edit users to import/templates while keeping data export manage-only", async () => {
    const csv = "名称,数量\r\nA,1\r\n";
    await previewCsv(cookies.view!, csv).expect(403);
    const editPreview = await previewCsv(cookies.edit!, csv).expect(200);
    const managePreview = await previewCsv(cookies.manage!, csv).expect(200);
    const adminPreview = await previewCsv(adminCookie, csv).expect(200);
    await request(server()).post(`/api/tables/${tableId}/exports`).set("Cookie", cookies.view!)
      .send({ format: "csv", scope: "table" }).expect(403);
    await request(server()).post(`/api/tables/${tableId}/exports`).set("Cookie", cookies.edit!)
      .send({ format: "csv", scope: "table" }).expect(403);
    await request(server()).get(`/api/tables/${tableId}/imports/template`).set("Cookie", cookies.view!).expect(403);
    const template = await request(server()).get(`/api/tables/${tableId}/imports/template`)
      .set("Cookie", cookies.edit!).buffer(true).parse(binaryParser as never).expect(200);
    const templateBook = new ExcelJS.Workbook();
    await templateBook.xlsx.load(template.body as never);
    expect(templateBook.worksheets.map((sheet) => sheet.name)).toEqual(["数据填写", "字段说明"]);
    expect(templateBook.getWorksheet("数据填写")?.getRow(1).values).toEqual(expect.arrayContaining(["名称", "数量"]));
    expect(templateBook.getWorksheet("数据填写")?.rowCount).toBe(1);
    await request(server()).get(`/api/tables/${tableId}/imports/template`).set("Cookie", cookies.manage!).expect(200);
    await request(server()).get(`/api/tables/${tableId}/imports/template`).set("Cookie", adminCookie).expect(200);
    await prisma.tablePermission.update({
      where: { userId_tableId: { userId: userIds.manage!, tableId } },
      data: { permission: "view" },
    });
    await request(server())
      .delete(`/api/tables/${tableId}/imports/${managePreview.body.importSessionId as string}`)
      .set("Cookie", cookies.manage!)
      .expect(403);
    await prisma.tablePermission.update({
      where: { userId_tableId: { userId: userIds.manage!, tableId } },
      data: { permission: "manage" },
    });
    await request(server())
      .delete(`/api/tables/${tableId}/imports/${managePreview.body.importSessionId as string}`)
      .set("Cookie", cookies.manage!)
      .expect(200);
    await request(server())
      .delete(`/api/tables/${tableId}/imports/${editPreview.body.importSessionId as string}`)
      .set("Cookie", cookies.edit!)
      .expect(200);
    await request(server())
      .delete(`/api/tables/${tableId}/imports/${adminPreview.body.importSessionId as string}`)
      .set("Cookie", adminCookie)
      .expect(200);
  });

  it("previews without Record, Relation, or Record audit writes and suggests exact mappings", async () => {
    const before = await Promise.all([
      prisma.record.count({ where: { tableId } }),
      prisma.recordRelation.count(),
      prisma.auditLog.count({ where: { tableId, metadata: { path: ["eventType"], equals: "RECORD_CREATED" } } }),
    ]);
    const response = await previewCsv(cookies.manage!, "名称,数量,金额\r\n预览,1,2.50\r\n").expect(200);
    expect(response.body).toMatchObject({
      file: { fileType: "csv" },
      detectedEncoding: "utf-8",
      detectedDelimiter: "comma",
      suggestedHeaderRow: 1,
    });
    expect(response.body.mappingSuggestions).toEqual(expect.arrayContaining([
      { sourceColumnIndex: 0, header: "名称", targetFieldId: nameFieldId },
      { sourceColumnIndex: 1, header: "数量", targetFieldId: numberFieldId },
    ]));
    const after = await Promise.all([
      prisma.record.count({ where: { tableId } }),
      prisma.recordRelation.count(),
      prisma.auditLog.count({ where: { tableId, metadata: { path: ["eventType"], equals: "RECORD_CREATED" } } }),
    ]);
    expect(after).toEqual(before);
    await request(server()).delete(`/api/tables/${tableId}/imports/${response.body.importSessionId as string}`)
      .set("Cookie", cookies.manage!).expect(200);
  });

  it("returns all possible Header rows in Preview and stabilizes oversized upload errors", async () => {
    const csv = [
      ...Array.from({ length: 99 }, () => ","),
      "名称,数量",
      "第 101 行,99",
    ].join("\r\n");
    const response = await previewCsv(cookies.manage!, csv).expect(200);
    expect(response.body.suggestedHeaderRow).toBe(100);
    expect(response.body.previewRows).toHaveLength(100);
    expect(response.body.previewRows[99]).toEqual(["名称", "数量"]);
    await request(server()).delete(`/api/tables/${tableId}/imports/${response.body.importSessionId as string}`)
      .set("Cookie", cookies.manage!).expect(200);

    await request(server()).post(`/api/tables/${tableId}/imports/preview`)
      .set("Cookie", cookies.manage!)
      .attach("file", Buffer.alloc(MAX_IMPORT_FILE_BYTES + 1, 0x61), {
        filename: "too-large.csv",
        contentType: "text/csv",
      })
      .expect(413)
      .expect((result) => expect(result.body.code).toBe("IMPORT_FILE_TOO_LARGE"));
  });

  it("fully validates and atomically imports typed values, selects, and relations", async () => {
    const headers = ["名称", "数量", "金额", "日期", "有效", "状态", "标签", "关联"];
    const response = await previewCsv(cookies.manage!, [
      headers.join(","),
      '"记录,一",101,12.50,2026-08-10,是,待处理,"红;蓝",Alpha',
      "记录二,102,-5.25,2026-08-11,FALSE,待处理,蓝,Alpha",
      ",,,,,,,",
    ].join("\r\n")).expect(200);
    const importSessionId = response.body.importSessionId as string;
    const input = { headerRow: 1, encoding: "utf-8", delimiter: "comma", mappings: mappings(headers) };
    const countsBefore = await Promise.all([
      prisma.record.count({ where: { tableId } }),
      prisma.recordRelation.count({ where: { sourceFieldId: relationFieldId, deletedAt: null } }),
    ]);
    const validated = await request(server()).post(`/api/tables/${tableId}/imports/${importSessionId}/validate`)
      .set("Cookie", cookies.manage!).send(input).expect(200);
    expect(validated.body).toMatchObject({
      rowCount: 3,
      blankRows: 1,
      dataRows: 2,
      validRows: 2,
      errorCount: 0,
      canCommit: true,
    });
    expect(await Promise.all([
      prisma.record.count({ where: { tableId } }),
      prisma.recordRelation.count({ where: { sourceFieldId: relationFieldId, deletedAt: null } }),
    ])).toEqual(countsBefore);
    const committed = await request(server()).post(`/api/tables/${tableId}/imports/${importSessionId}/commit`)
      .set("Cookie", cookies.manage!).send({ ...input, validationHash: validated.body.validationHash }).expect(200);
    expect(committed.body.createdCount).toBe(2);
    const records = await prisma.record.findMany({ where: { tableId, deletedAt: null }, orderBy: { createdAt: "asc" } });
    expect(records).toHaveLength(countsBefore[0] + 2);
    const imported = records.filter((record) => ["记录,一", "记录二"].includes((record.data as Record<string, unknown>)[nameFieldId] as string));
    expect(imported).toHaveLength(2);
    const firstImported = imported.find((record) => (record.data as Record<string, unknown>)[nameFieldId] === "记录,一");
    expect(firstImported?.data).toMatchObject({
      [nameFieldId]: "记录,一",
      [numberFieldId]: 101,
      [currencyFieldId]: 12.5,
      [dateFieldId]: "2026-08-10",
      [checkboxFieldId]: true,
      [selectFieldId]: pendingOptionId,
      [multiFieldId]: [redOptionId, blueOptionId],
    });
    expect(await prisma.recordRelation.count({
      where: { sourceRecordId: { in: imported.map((record) => record.id) }, targetRecordId: alphaTargetId, deletedAt: null },
    })).toBe(2);
    expect(await prisma.auditLog.count({ where: { tableId, metadata: { path: ["eventType"], equals: "IMPORT_COMMITTED" } } })).toBe(1);
    await request(server()).post(`/api/tables/${tableId}/imports/${importSessionId}/validate`)
      .set("Cookie", cookies.manage!).send(input).expect(404);
  });

  it("rejects duplicate mappings, computed writes, internal unique duplicates, and ambiguous relations", async () => {
    const duplicate = await previewCsv(cookies.manage!, "名称,数量\r\nA,201\r\n").expect(200);
    await request(server()).post(`/api/tables/${tableId}/imports/${duplicate.body.importSessionId as string}/validate`)
      .set("Cookie", cookies.manage!).send({
        headerRow: 1,
        mappings: [
          { sourceColumnIndex: 0, targetFieldId: nameFieldId },
          { sourceColumnIndex: 1, targetFieldId: nameFieldId },
        ],
      }).expect(400).expect((result) => expect(result.body.code).toBe("IMPORT_MAPPING_INVALID"));

    const computed = await previewCsv(cookies.manage!, "名称,计算\r\nB,2\r\n").expect(200);
    await request(server()).post(`/api/tables/${tableId}/imports/${computed.body.importSessionId as string}/validate`)
      .set("Cookie", cookies.manage!).send({ headerRow: 1, mappings: mappings(["名称", "计算"]) })
      .expect(400).expect((result) => expect(result.body.code).toBe("IMPORT_FIELD_NOT_WRITABLE"));

    const unique = await previewCsv(cookies.manage!, "名称,数量\r\nC,301\r\nD,301\r\n").expect(200);
    const uniqueResult = await request(server()).post(`/api/tables/${tableId}/imports/${unique.body.importSessionId as string}/validate`)
      .set("Cookie", cookies.manage!).send({ headerRow: 1, mappings: mappings(["名称", "数量"]) }).expect(200);
    expect(uniqueResult.body).toMatchObject({ canCommit: false, errorCount: 1 });
    expect(uniqueResult.body.errors[0].code).toBe("UNIQUE_FIELD_CONFLICT");

    const relation = await previewCsv(cookies.manage!, "名称,数量,关联\r\nE,302,Duplicate\r\n").expect(200);
    const relationResult = await request(server()).post(`/api/tables/${tableId}/imports/${relation.body.importSessionId as string}/validate`)
      .set("Cookie", cookies.manage!).send({ headerRow: 1, mappings: mappings(["名称", "数量", "关联"]) }).expect(200);
    expect(relationResult.body.errors[0].code).toBe("RELATION_TARGET_AMBIGUOUS");
  });

  it("rejects XLSX formulas and cross-user session access", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("数据");
    sheet.addRow(["名称", "数量"]);
    sheet.addRow(["公式行", { formula: "1+1", result: 2 }]);
    const workbookBuffer = Buffer.from(await workbook.xlsx.writeBuffer() as never);
    const preview = await request(server()).post(`/api/tables/${tableId}/imports/preview`)
      .set("Cookie", cookies.manage!)
      .attach("file", workbookBuffer, { filename: "formula.xlsx", contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })
      .expect(200);
    await request(server()).post(`/api/tables/${tableId}/imports/${preview.body.importSessionId as string}/validate`)
      .set("Cookie", cookies.edit!).send({ headerRow: 1, sheetName: "数据", mappings: mappings(["名称", "数量"]) })
      .expect(403);
    const validated = await request(server()).post(`/api/tables/${tableId}/imports/${preview.body.importSessionId as string}/validate`)
      .set("Cookie", cookies.manage!).send({ headerRow: 1, sheetName: "数据", mappings: mappings(["名称", "数量"]) })
      .expect(200);
    expect(validated.body.errors[0].code).toBe("IMPORT_FORMULA_CELL_NOT_SUPPORTED");
  });

  it("rolls back all rows when a validated unique value conflicts at commit", async () => {
    const preview = await previewCsv(cookies.manage!, "名称,数量\r\n冲突导入,401\r\n同行,402\r\n").expect(200);
    const input = { headerRow: 1, mappings: mappings(["名称", "数量"]) };
    const validated = await request(server()).post(`/api/tables/${tableId}/imports/${preview.body.importSessionId as string}/validate`)
      .set("Cookie", cookies.manage!).send(input).expect(200);
    expect(validated.body.canCommit).toBe(true);
    await request(server()).post(`/api/tables/${tableId}/records`).set("Cookie", adminCookie)
      .send({ data: { [nameFieldId]: "并发记录", [numberFieldId]: 401 } }).expect(201);
    const before = await prisma.record.count({ where: { tableId, deletedAt: null } });
    await request(server()).post(`/api/tables/${tableId}/imports/${preview.body.importSessionId as string}/commit`)
      .set("Cookie", cookies.manage!).send({ ...input, validationHash: validated.body.validationHash })
      .expect(409).expect((result) => expect(result.body.code).toBe("IMPORT_COMMIT_CONFLICT"));
    expect(await prisma.record.count({ where: { tableId, deletedAt: null } })).toBe(before);
    expect(await prisma.record.findFirst({ where: { tableId, data: { path: [nameFieldId], equals: "同行" } } })).toBeNull();
  });

  it("allows exactly one of two concurrent unique imports to commit", async () => {
    const uniqueValue = 700_000 + Math.floor(Math.random() * 100_000);
    const inputs = await Promise.all(["并发导入一", "并发导入二"].map(async (name) => {
      const preview = await previewCsv(cookies.manage!, `名称,数量\r\n${name},${uniqueValue}\r\n`).expect(200);
      const input = { headerRow: 1, mappings: mappings(["名称", "数量"]) };
      const validated = await request(server())
        .post(`/api/tables/${tableId}/imports/${preview.body.importSessionId as string}/validate`)
        .set("Cookie", cookies.manage!)
        .send(input)
        .expect(200);
      expect(validated.body.canCommit).toBe(true);
      return {
        importSessionId: preview.body.importSessionId as string,
        input,
        validationHash: validated.body.validationHash as string,
      };
    }));

    const responses = await Promise.all(inputs.map((entry) => request(server())
      .post(`/api/tables/${tableId}/imports/${entry.importSessionId}/commit`)
      .set("Cookie", cookies.manage!)
      .send({ ...entry.input, validationHash: entry.validationHash })));
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(responses.find((response) => response.status === 409)?.body.code).toBe("IMPORT_COMMIT_CONFLICT");
    expect(await prisma.record.count({
      where: {
        tableId,
        deletedAt: null,
        data: { path: [numberFieldId], equals: uniqueValue },
      },
    })).toBe(1);
  });

  it("exports paged CSV/XLSX values safely and enforces target permissions", async () => {
    await request(server()).post(`/api/tables/${tableId}/records`).set("Cookie", adminCookie)
      .send({ data: { [nameFieldId]: "=1+1", [numberFieldId]: 501, [relationFieldId]: alphaTargetId } }).expect(201);
    const csv = await request(server()).post(`/api/tables/${tableId}/exports`)
      .set("Cookie", cookies.manage!)
      .send({ format: "csv", scope: "current_view", query: { filters: [{ fieldId: numberFieldId, operator: "greater_than", value: 500 }] }, fieldIds: [nameFieldId, relationFieldId, formulaFieldId] })
      .buffer(true).parse(binaryParser as never).expect(200);
    const csvBuffer = csv.body as Buffer;
    expect(csvBuffer.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    const csvText = csvBuffer.toString("utf8");
    expect(csvText).toContain("'=1+1");
    expect(csvText).toContain("Alpha");
    expect(csvText).toContain("1002");
    expect(csvText).toContain("\r\n");

    const xlsx = await request(server()).post(`/api/tables/${tableId}/exports`)
      .set("Cookie", adminCookie)
      .send({ format: "xlsx", scope: "current_view", query: { filters: [{ fieldId: numberFieldId, operator: "equals", value: 501 }] }, fieldIds: [nameFieldId, formulaFieldId] })
      .buffer(true).parse(binaryParser as never).expect(200);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(xlsx.body as never);
    expect(workbook.worksheets[0]?.getCell("A2").value).toBe("=1+1");
    expect(workbook.worksheets[0]?.getCell("A2").type).toBe(ExcelJS.ValueType.String);
    expect(workbook.worksheets[0]?.getCell("B2").value).toBe(1002);

    await prisma.tablePermission.delete({ where: { userId_tableId: { userId: userIds.manage!, tableId: targetTableId } } });
    await request(server()).post(`/api/tables/${tableId}/exports`).set("Cookie", cookies.manage!)
      .send({ format: "csv", scope: "current_view", query: {}, fieldIds: [relationFieldId] })
      .expect(403).expect((result) => expect(result.body.code).toBe("EXPORT_FIELD_FORBIDDEN"));
  });
});
