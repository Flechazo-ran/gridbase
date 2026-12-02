import { createHash, randomUUID } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { resolve } from "node:path";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaPg } from "@prisma/adapter-pg";
import ExcelJS from "exceljs";
import request, { type Response } from "supertest";

import { AppModule } from "../../src/app.module";
import { configureApp } from "../../src/app.setup";
import { PrismaClient } from "../../src/generated/prisma/client";
import { hashPassword } from "../../src/modules/auth/auth.crypto";

jest.setTimeout(180_000);

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing Attachments integration environment: ${name}`);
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
const storageRoot = required("FILE_STORAGE_ROOT");
const prisma = new PrismaClient({ adapter: new PrismaPg(databaseUrl) });
const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
const userPassword = `Attachments-${randomUUID()}`;
const PDF = Buffer.concat([Buffer.from("%PDF-1.7\n", "ascii"), Buffer.alloc(4096, 0x20)]);
const MB = 1024 * 1024;

describe("Attachments attachments integration", () => {
  let app: INestApplication;
  let adminCookie: string;
  let tableId: string;
  let primaryFieldId: string;
  let attachmentFieldId: string;
  let readonlyFieldId: string;
  let singleFieldId: string;
  const userIds: Record<string, string> = {};
  const cookies: Record<string, string> = {};

  const server = () => app.getHttpServer();

  async function login(username: string, password: string): Promise<string> {
    return cookie(await request(server()).post("/api/auth/login").send({ username, password }).expect(200));
  }

  async function createRecord(name: string): Promise<{ id: string; version: number }> {
    const response = await request(server()).post(`/api/tables/${tableId}/records`).set("Cookie", adminCookie)
      .send({ data: { [primaryFieldId]: name } }).expect(201);
    return { id: response.body.id as string, version: response.body.version as number };
  }

  function upload(
    authCookie: string,
    recordId: string,
    fieldId: string,
    version: number,
    files: Array<{ name: string; type: string; content: Buffer }>,
  ) {
    let operation = request(server()).post(`/api/records/${recordId}/fields/${fieldId}/attachments`)
      .set("Cookie", authCookie).field("version", String(version));
    for (const file of files) operation = operation.attach("files", file.content, { filename: file.name, contentType: file.type });
    return operation;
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

    const table = await request(server()).post("/api/tables").set("Cookie", adminCookie)
      .send({ name: `Attachments Attachments ${suffix}` }).expect(201);
    tableId = table.body.id as string;
    primaryFieldId = table.body.primaryFieldId as string;
    const createField = async (name: string, fieldType: string, extra: Record<string, unknown> = {}) => (
      await request(server()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie)
        .send({ name, fieldType, ...extra }).expect(201)
    ).body.id as string;
    await createField("备注", "text");
    attachmentFieldId = await createField("附件资料", "attachment");
    readonlyFieldId = await createField("只读附件", "attachment", { readonly: true });
    singleFieldId = await createField("单文件", "attachment", { config: { multiple: false, maxFiles: 1 } });

    for (const permission of ["view", "edit", "manage", "none"] as const) {
      const user = await prisma.user.create({
        data: {
          username: `attachments_${permission}_${suffix}`,
          displayName: `Attachments ${permission}`,
          passwordHash: await hashPassword(userPassword),
          mustChangePassword: false,
        },
      });
      userIds[permission] = user.id;
      if (permission !== "none") {
        await prisma.tablePermission.create({ data: { userId: user.id, tableId, permission } });
      }
      cookies[permission] = await login(user.username, userPassword);
    }
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it("makes attachment the thirteenth available field type with strict metadata constraints", async () => {
    const field = await prisma.dataField.findUniqueOrThrow({ where: { id: attachmentFieldId } });
    expect(field.config).toEqual({ multiple: true, maxFiles: 10 });
    expect(field.required).toBe(false);
    expect(field.uniqueValue).toBe(false);
    await request(server()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie)
      .send({ name: "非法必填附件", fieldType: "attachment", required: true }).expect(400)
      .expect((response) => expect(response.body.code).toBe("INVALID_ATTACHMENT_CONFIG"));
    await request(server()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie)
      .send({ name: "非法唯一附件", fieldType: "attachment", uniqueValue: true }).expect(400)
      .expect((response) => expect(response.body.code).toBe("INVALID_ATTACHMENT_CONFIG"));
    await request(server()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie)
      .send({ name: "非法配置附件", fieldType: "attachment", config: { multiple: false, maxFiles: 2 } }).expect(400)
      .expect((response) => expect(response.body.code).toBe("INVALID_FIELD_CONFIG"));
    await request(server()).patch(`/api/tables/${tableId}/primary-field`).set("Cookie", adminCookie)
      .send({ fieldId: attachmentFieldId }).expect(400)
      .expect((response) => expect(response.body.code).toBe("INVALID_PRIMARY_FIELD_TYPE"));
  });

  it("enforces edit/manage/admin upload while view and none receive 403", async () => {
    const records = {
      view: await createRecord("view upload"),
      none: await createRecord("none upload"),
      edit: await createRecord("edit upload"),
      manage: await createRecord("manage upload"),
      admin: await createRecord("admin upload"),
    };
    await upload(cookies.view!, records.view.id, attachmentFieldId, 1, [{ name: "view.txt", type: "text/plain", content: Buffer.from("view") }]).expect(403);
    await upload(cookies.none!, records.none.id, attachmentFieldId, 1, [{ name: "none.txt", type: "text/plain", content: Buffer.from("none") }]).expect(403);
    for (const permission of ["edit", "manage"] as const) {
      const response = await upload(cookies[permission]!, records[permission].id, attachmentFieldId, 1, [
        { name: `${permission}.txt`, type: "text/plain", content: Buffer.from(permission) },
      ]).expect(200);
      expect(response.body.version).toBe(2);
    }
    await upload(adminCookie, records.admin.id, attachmentFieldId, 1, [
      { name: "admin.txt", type: "text/plain", content: Buffer.from("admin") },
    ]).expect(200).expect((response) => expect(response.body.version).toBe(2));
  });

  it("atomically uploads multiple files, keeps records.data clean, and materializes all read paths", async () => {
    const record = await createRecord("materialized");
    const response = await upload(adminCookie, record.id, attachmentFieldId, 1, [
      { name: "中文资料.pdf", type: "application/pdf", content: PDF },
      { name: "=formula.csv", type: "text/csv", content: Buffer.from("a,b\n1,2\n") },
    ]).expect(200);
    expect(response.body).toMatchObject({ recordId: record.id, version: 2 });
    const values = response.body.attachments[attachmentFieldId] as Array<Record<string, unknown>>;
    expect(values.map((value) => value.name)).toEqual(["中文资料.pdf", "=formula.csv"]);
    expect(values[0]).not.toHaveProperty("storagePath");
    expect(values[0]).not.toHaveProperty("sha256");
    const stored = await prisma.record.findUniqueOrThrow({ where: { id: record.id } });
    expect(stored.data).not.toHaveProperty(attachmentFieldId);
    expect(await prisma.attachment.count({ where: { recordAttachments: { some: { recordId: record.id, deletedAt: null } } } })).toBe(2);

    const get = await request(server()).get(`/api/records/${record.id}`).set("Cookie", cookies.view!).expect(200);
    expect(get.body.data[attachmentFieldId].map((value: { name: string }) => value.name)).toEqual(["中文资料.pdf", "=formula.csv"]);
    const list = await request(server()).get(`/api/tables/${tableId}/records?limit=200&offset=0`).set("Cookie", cookies.view!).expect(200);
    expect(list.body.items.find((item: { id: string }) => item.id === record.id).data[attachmentFieldId]).toHaveLength(2);
    const query = await request(server()).post(`/api/tables/${tableId}/records/query`).set("Cookie", cookies.view!)
      .send({ limit: 200, offset: 0 }).expect(200);
    expect(query.body.items.find((item: { id: string }) => item.id === record.id).data[attachmentFieldId]).toHaveLength(2);

    await request(server()).patch(`/api/records/${record.id}`).set("Cookie", adminCookie)
      .send({ version: 2, data: { [attachmentFieldId]: [] } }).expect(400)
      .expect((result) => expect(result.body.code).toBe("ATTACHMENT_FIELD_REQUIRES_UPLOAD"));
    await request(server()).patch(`/api/records/${record.id}/cells/${attachmentFieldId}`).set("Cookie", adminCookie)
      .send({ version: 2, value: [values[0]!.id] }).expect(400)
      .expect((result) => expect(result.body.code).toBe("ATTACHMENT_FIELD_REQUIRES_UPLOAD"));
  });

  it("rejects invalid multi-file requests atomically and cleans optimistic losers", async () => {
    const invalidRecord = await createRecord("atomic invalid");
    const beforeFiles = await prisma.attachment.count();
    await upload(adminCookie, invalidRecord.id, attachmentFieldId, 1, [
      { name: "valid.txt", type: "text/plain", content: Buffer.from("valid") },
      { name: "fake.pdf", type: "application/pdf", content: Buffer.from("not pdf") },
    ]).expect(400).expect((response) => expect(response.body.code).toBe("FILE_TYPE_MISMATCH"));
    expect(await prisma.attachment.count()).toBe(beforeFiles);
    expect((await prisma.record.findUniqueOrThrow({ where: { id: invalidRecord.id } })).version).toBe(1n);

    const concurrent = await createRecord("concurrent upload");
    const [left, right] = await Promise.all([
      upload(adminCookie, concurrent.id, attachmentFieldId, 1, [{ name: "left.txt", type: "text/plain", content: Buffer.from("left") }]),
      upload(adminCookie, concurrent.id, attachmentFieldId, 1, [{ name: "right.txt", type: "text/plain", content: Buffer.from("right") }]),
    ]);
    expect([left.status, right.status].sort()).toEqual([200, 409]);
    expect(await prisma.recordAttachment.count({ where: { recordId: concurrent.id, deletedAt: null } })).toBe(1);
    expect((await prisma.record.findUniqueOrThrow({ where: { id: concurrent.id } })).version).toBe(2n);
  });

  it("cleans temporary files after multipart validation failures", async () => {
    const record = await createRecord("temp cleanup");
    const tempRoot = resolve(storageRoot, ".tmp");
    const before = await readdir(tempRoot).catch(() => []);
    await request(server()).post(`/api/records/${record.id}/fields/${attachmentFieldId}/attachments`)
      .set("Cookie", adminCookie)
      .field("version", "not-a-version")
      .attach("files", Buffer.from("valid"), { filename: "valid.txt", contentType: "text/plain" })
      .expect(400)
      .expect((response) => expect(response.body.code).toBe("VALIDATION_ERROR"));
    expect(await readdir(tempRoot)).toEqual(before);

    expect(await readdir(tempRoot)).toEqual(before);
    expect((await prisma.record.findUniqueOrThrow({ where: { id: record.id } })).version).toBe(1n);
  });

  it.each([1, 20])("streams an exact %i MB attachment through upload and download", async (megabytes) => {
    const record = await createRecord(`stream ${megabytes} MB`);
    const content = Buffer.alloc(megabytes * MB, 0x61);
    const expectedSha = createHash("sha256").update(content).digest("hex");
    const uploadStarted = performance.now();
    const uploaded = await upload(adminCookie, record.id, attachmentFieldId, 1, [
      { name: `stream-${megabytes}mb.txt`, type: "text/plain", content },
    ]).expect(200);
    const uploadElapsed = performance.now() - uploadStarted;
    const id = uploaded.body.attachments[attachmentFieldId][0].id as string;
    const stored = await prisma.attachment.findUniqueOrThrow({ where: { id } });
    expect(stored.fileSize).toBe(BigInt(content.length));
    expect(stored.sha256).toBe(expectedSha);

    const downloadStarted = performance.now();
    const downloaded = await request(server()).get(`/api/attachments/${id}/download`)
      .set("Cookie", adminCookie)
      .buffer(true)
      .parse(binaryParser as never)
      .expect(200);
    const downloadElapsed = performance.now() - downloadStarted;
    expect(downloaded.headers["content-length"]).toBe(String(content.length));
    expect(createHash("sha256").update(downloaded.body as Buffer).digest("hex")).toBe(expectedSha);
    console.info(
      `[attachments-stream] size=${megabytes}MB upload=${uploadElapsed.toFixed(1)}ms download=${downloadElapsed.toFixed(1)}ms`,
    );
  });

  it("enforces readonly, single-file, maxFiles, and safe config lowering", async () => {
    const readonlyRecord = await createRecord("readonly");
    await upload(adminCookie, readonlyRecord.id, readonlyFieldId, 1, [
      { name: "blocked.txt", type: "text/plain", content: Buffer.from("blocked") },
    ]).expect(400).expect((response) => expect(response.body.code).toBe("READONLY_FIELD_WRITE"));
    const singleRecord = await createRecord("single");
    await upload(adminCookie, singleRecord.id, singleFieldId, 1, [
      { name: "one.txt", type: "text/plain", content: Buffer.from("one") },
    ]).expect(200);
    await upload(adminCookie, singleRecord.id, singleFieldId, 2, [
      { name: "two.txt", type: "text/plain", content: Buffer.from("two") },
    ]).expect(409).expect((response) => expect(response.body.code).toBe("ATTACHMENT_LIMIT_EXCEEDED"));

    const loweringFieldId = (await request(server()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie)
      .send({ name: `降级测试附件 ${suffix}`, fieldType: "attachment" }).expect(201)).body.id as string;
    const lowering = await createRecord("lowering");
    const uploaded = await upload(adminCookie, lowering.id, loweringFieldId, 1, [
      { name: "one.txt", type: "text/plain", content: Buffer.from("one") },
      { name: "two.txt", type: "text/plain", content: Buffer.from("two") },
    ]).expect(200);
    await request(server()).patch(`/api/fields/${loweringFieldId}`).set("Cookie", adminCookie)
      .send({ config: { multiple: false, maxFiles: 1 } }).expect(409)
      .expect((response) => expect(response.body.code).toBe("FIELD_CONSTRAINT_CONFLICT"));
    const ids = (uploaded.body.attachments[loweringFieldId] as Array<{ id: string }>).map((item) => item.id);
    await request(server()).delete(`/api/records/${lowering.id}/fields/${loweringFieldId}/attachments/${ids[1]}?version=2`)
      .set("Cookie", adminCookie).expect(200);
    await request(server()).patch(`/api/fields/${loweringFieldId}`).set("Cookie", adminCookie)
      .send({ config: { multiple: false, maxFiles: 1 } }).expect(200);
  });

  it("reorders, removes, soft-deletes metadata, retains bytes, and increments version once", async () => {
    await request(server()).patch(`/api/fields/${attachmentFieldId}`).set("Cookie", adminCookie)
      .send({ config: { multiple: true, maxFiles: 10 } }).expect(200);
    const record = await createRecord("reorder remove");
    const uploadResponse = await upload(adminCookie, record.id, attachmentFieldId, 1, [
      { name: "first.txt", type: "text/plain", content: Buffer.from("first") },
      { name: "second.txt", type: "text/plain", content: Buffer.from("second") },
    ]).expect(200);
    const ids = (uploadResponse.body.attachments[attachmentFieldId] as Array<{ id: string }>).map((value) => value.id);
    const reordered = await request(server()).patch(`/api/records/${record.id}/fields/${attachmentFieldId}/attachments/reorder`)
      .set("Cookie", adminCookie).send({ version: 2, attachmentIds: [ids[1], ids[0]] }).expect(200);
    expect(reordered.body.version).toBe(3);
    expect(reordered.body.attachments[attachmentFieldId].map((value: { id: string }) => value.id)).toEqual([ids[1], ids[0]]);
    await request(server()).patch(`/api/records/${record.id}/fields/${attachmentFieldId}/attachments/reorder`)
      .set("Cookie", adminCookie).send({ version: 3, attachmentIds: [ids[1], ids[1]] }).expect(400)
      .expect((response) => expect(response.body.code).toBe("ATTACHMENT_REORDER_INVALID"));

    const metadata = await prisma.attachment.findUniqueOrThrow({ where: { id: ids[1] } });
    const filePath = resolve(storageRoot, metadata.storagePath);
    const removed = await request(server()).delete(`/api/records/${record.id}/fields/${attachmentFieldId}/attachments/${ids[1]}?version=3`)
      .set("Cookie", adminCookie).expect(200);
    expect(removed.body.version).toBe(4);
    expect(removed.body.attachments[attachmentFieldId]).toMatchObject([{ id: ids[0], position: 0 }]);
    expect((await prisma.recordAttachment.findFirstOrThrow({ where: { recordId: record.id, attachmentId: ids[1] } })).deletedAt).not.toBeNull();
    expect((await prisma.attachment.findUniqueOrThrow({ where: { id: ids[1] } })).deletedAt).not.toBeNull();
    await expect(stat(filePath)).resolves.toMatchObject({ isFile: expect.any(Function) });
    await request(server()).get(`/api/attachments/${ids[1]}/download`).set("Cookie", adminCookie).expect(404);
  });

  it("streams safe downloads with no ID oracle and without changing Record version", async () => {
    const record = await createRecord("download");
    const uploadResponse = await upload(adminCookie, record.id, attachmentFieldId, 1, [
      { name: "中文下载.pdf", type: "application/pdf", content: PDF },
    ]).expect(200);
    const id = uploadResponse.body.attachments[attachmentFieldId][0].id as string;
    const before = await prisma.record.findUniqueOrThrow({ where: { id: record.id } });
    const response = await request(server()).get(`/api/attachments/${id}/download`).set("Cookie", cookies.view!)
      .buffer(true).parse(binaryParser as never).expect(200);
    expect(response.body).toEqual(PDF);
    expect(response.headers["content-disposition"]).toMatch(/^attachment;/);
    expect(response.headers["content-disposition"]).toContain("filename*=UTF-8''");
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.headers["content-security-policy"]).toBe("sandbox");
    const preview = await request(server()).get(`/api/attachments/${id}/preview`).set("Cookie", cookies.view!)
      .buffer(true).parse(binaryParser as never).expect(200);
    expect(preview.body).toEqual(PDF);
    expect(preview.headers["content-disposition"]).toMatch(/^inline;/);
    expect(preview.headers["content-security-policy"]).toBe("sandbox");
    await request(server()).get(`/api/attachments/${id}/download`).set("Cookie", cookies.none!).expect(404)
      .expect((result) => expect(result.body).toEqual({ code: "ATTACHMENT_NOT_FOUND", message: expect.any(String), details: {} }));
    await request(server()).get(`/api/attachments/${id}/preview`).set("Cookie", cookies.none!).expect(404);
    await request(server()).get(`/api/attachments/${randomUUID()}/download`).set("Cookie", cookies.view!).expect(404)
      .expect((result) => expect(result.body.code).toBe("ATTACHMENT_NOT_FOUND"));
    expect((await prisma.record.findUniqueOrThrow({ where: { id: record.id } })).version).toBe(before.version);
    expect(await prisma.auditLog.count({ where: { recordId: record.id, metadata: { path: ["eventType"], equals: "ATTACHMENT_DOWNLOADED" } } })).toBe(2);
  });

  it("keeps attachment unavailable to View query, Formula, and Import targets while exporting filenames safely", async () => {
    await request(server()).post(`/api/tables/${tableId}/records/query`).set("Cookie", adminCookie)
      .send({ limit: 20, offset: 0, filters: [{ fieldId: attachmentFieldId, operator: "is_not_empty" }] }).expect(400)
      .expect((response) => expect(response.body.code).toBe("FILTER_FIELD_TYPE_NOT_SUPPORTED"));
    await request(server()).post(`/api/tables/${tableId}/records/query`).set("Cookie", adminCookie)
      .send({ limit: 20, offset: 0, sorts: [{ fieldId: attachmentFieldId, direction: "asc" }] }).expect(400)
      .expect((response) => expect(response.body.code).toBe("SORT_FIELD_TYPE_NOT_SUPPORTED"));
    await request(server()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie)
      .send({ name: "非法附件公式", fieldType: "formula", config: { expression: `FIELD("${attachmentFieldId}")`, resultType: "text" } }).expect(400)
      .expect((response) => expect(response.body.code).toBe("FORMULA_FIELD_TYPE_NOT_SUPPORTED"));

    const record = await createRecord("export attachment");
    await upload(adminCookie, record.id, attachmentFieldId, 1, [
      { name: "=dangerous.csv", type: "text/csv", content: Buffer.from("safe") },
    ]).expect(200);
    const exported = await request(server()).post(`/api/tables/${tableId}/exports`).set("Cookie", adminCookie)
      .send({ format: "csv", scope: "table", fieldIds: [attachmentFieldId] })
      .buffer(true).parse(binaryParser as never).expect(200);
    const csv = (exported.body as Buffer).toString("utf8");
    expect(csv).toContain("'=dangerous.csv");
    expect(csv).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}/i);
    const xlsxExport = await request(server()).post(`/api/tables/${tableId}/exports`).set("Cookie", adminCookie)
      .send({ format: "xlsx", scope: "table", fieldIds: [attachmentFieldId] })
      .buffer(true).parse(binaryParser as never).expect(200);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(xlsxExport.body as never);
    const attachmentCells: ExcelJS.Cell[] = [];
    workbook.worksheets[0]?.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (rowNumber > 1 && row.getCell(1).value === "=dangerous.csv") attachmentCells.push(row.getCell(1));
    });
    expect(attachmentCells).toHaveLength(1);
    expect(attachmentCells[0]?.type).not.toBe(6);
    const preview = await request(server()).post(`/api/tables/${tableId}/imports/preview`).set("Cookie", cookies.manage!)
      .attach("file", Buffer.from("附件资料\nexample.pdf\n"), { filename: "import.csv", contentType: "text/csv" }).expect(200);
    expect(preview.body.mappingSuggestions).not.toEqual(expect.arrayContaining([expect.objectContaining({ targetFieldId: attachmentFieldId })]));
    await request(server()).post(`/api/tables/${tableId}/imports/${preview.body.importSessionId as string}/validate`).set("Cookie", cookies.manage!)
      .send({ sheetName: "CSV", headerRow: 1, mappings: [{ sourceColumnIndex: 0, targetFieldId: attachmentFieldId }] }).expect(400)
      .expect((response) => expect(response.body.code).toBe("IMPORT_FIELD_NOT_WRITABLE"));
  });

  it("preserves bytes across Record, Field, and Table soft delete while denying downloads", async () => {
    const table = await request(server()).post("/api/tables").set("Cookie", adminCookie)
      .send({ name: `Attachments Soft Delete ${suffix}` }).expect(201);
    const secondaryTableId = table.body.id as string;
    const secondaryPrimary = table.body.primaryFieldId as string;
    const secondaryField = await request(server()).post(`/api/tables/${secondaryTableId}/fields`).set("Cookie", adminCookie)
      .send({ name: "附件", fieldType: "attachment" }).expect(201);
    const secondaryRecord = await request(server()).post(`/api/tables/${secondaryTableId}/records`).set("Cookie", adminCookie)
      .send({ data: { [secondaryPrimary]: "soft delete" } }).expect(201);
    const uploaded = await upload(adminCookie, secondaryRecord.body.id as string, secondaryField.body.id as string, 1, [
      { name: "preserved.txt", type: "text/plain", content: Buffer.from("preserved bytes") },
    ]).expect(200);
    const id = uploaded.body.attachments[secondaryField.body.id as string][0].id as string;
    const metadata = await prisma.attachment.findUniqueOrThrow({ where: { id } });
    const path = resolve(storageRoot, metadata.storagePath);
    await request(server()).delete(`/api/records/${secondaryRecord.body.id as string}?version=2`).set("Cookie", adminCookie).expect(200);
    await expect(readFile(path, "utf8")).resolves.toBe("preserved bytes");
    await request(server()).get(`/api/attachments/${id}/download`).set("Cookie", adminCookie).expect(404);
    await request(server()).delete(`/api/fields/${secondaryField.body.id as string}`).set("Cookie", adminCookie).expect(200);
    await request(server()).delete(`/api/tables/${secondaryTableId}`).set("Cookie", adminCookie).expect(200);
    await expect(readFile(path, "utf8")).resolves.toBe("preserved bytes");
  });
});
