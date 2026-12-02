import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaPg } from "@prisma/adapter-pg";
import request, { type Response } from "supertest";

import { AppModule } from "../../src/app.module";
import { configureApp } from "../../src/app.setup";
import { PrismaClient } from "../../src/generated/prisma/client";

jest.setTimeout(120_000);

const databaseUrl = process.env.DATABASE_URL!;
const adminUsername = "admin";
const adminPassword = "admin";
const prisma = new PrismaClient({ adapter: new PrismaPg(databaseUrl) });
const suffix = randomUUID().replaceAll("-", "").slice(0, 8);

function cookie(response: Response): string {
  const values = response.headers["set-cookie"];
  if (!Array.isArray(values) || !values[0]) throw new Error("Missing session cookie");
  return values[0].split(";", 1)[0]!;
}

describe("Trash and audit Trash and Audit administration", () => {
  let app: INestApplication;
  let adminCookie: string;
  let tableId: string;
  let primaryFieldId: string;
  let fieldId: string;
  let viewId: string;
  let attachmentFieldId: string;
  let recordId: string;

  beforeAll(async () => {
    await prisma.$connect();
    const admin = await prisma.user.findFirstOrThrow({ where: { username: adminUsername, deletedAt: null } });
    await prisma.user.update({ where: { id: admin.id }, data: { mustChangePassword: false } });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication(); configureApp(app); await app.init();
    adminCookie = cookie(await request(app.getHttpServer()).post("/api/auth/login").send({ username: adminUsername, password: adminPassword }).expect(200));
    const table = await request(app.getHttpServer()).post("/api/tables").set("Cookie", adminCookie).send({ name: `Trash and audit ${suffix}` }).expect(201);
    tableId = table.body.id as string;
    primaryFieldId = table.body.primaryFieldId as string;
    const field = await request(app.getHttpServer()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie).send({ name: "Trash and audit Field", fieldType: "text" }).expect(201);
    fieldId = field.body.id as string;
    const attachmentField = await request(app.getHttpServer()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie).send({ name: "Trash and audit Attachment", fieldType: "attachment", config: { multiple: false, maxFiles: 1 } }).expect(201);
    attachmentFieldId = attachmentField.body.id as string;
    const view = await request(app.getHttpServer()).post(`/api/tables/${tableId}/views`).set("Cookie", adminCookie).send({ name: "Trash and audit View" }).expect(201);
    viewId = view.body.id as string;
    const record = await request(app.getHttpServer()).post(`/api/tables/${tableId}/records`).set("Cookie", adminCookie).send({ data: { [primaryFieldId]: "restore me", [fieldId]: "preserved" } }).expect(201);
    recordId = record.body.id as string;
  });

  afterAll(async () => { if (app) await app.close(); await prisma.$disconnect(); });

  it("restricts Trash and Audit to administrators", async () => {
    await request(app.getHttpServer()).get("/api/admin/trash").expect(401);
    await request(app.getHttpServer()).get("/api/admin/audit-logs").expect(401);
  });

  it("restores a deleted Record with version increment and preserves data", async () => {
    await request(app.getHttpServer()).delete(`/api/records/${recordId}?version=1`).set("Cookie", adminCookie).expect(200);
    const listed = await request(app.getHttpServer()).get(`/api/admin/trash?resourceType=record&search=restore%20me`).set("Cookie", adminCookie).expect(200);
    expect(listed.body.items.some((item: { id: string }) => item.id === recordId)).toBe(true);
    await request(app.getHttpServer()).post(`/api/admin/trash/record/${recordId}/restore`).set("Cookie", adminCookie).send({}).expect(200).expect((response) => expect(response.body.version).toBe(3));
    const restored = await request(app.getHttpServer()).get(`/api/records/${recordId}`).set("Cookie", adminCookie).expect(200);
    expect(restored.body.data[fieldId]).toBe("preserved");
  });

  it("restores a deleted View while preserving its definition", async () => {
    await request(app.getHttpServer()).delete(`/api/views/${viewId}`).set("Cookie", adminCookie).expect(200);
    await request(app.getHttpServer()).post(`/api/admin/trash/view/${viewId}/restore`).set("Cookie", adminCookie).send({}).expect(200);
    await request(app.getHttpServer()).get(`/api/views/${viewId}`).set("Cookie", adminCookie).expect(200);
  });

  it("restores a field after validating historical Record values", async () => {
    await request(app.getHttpServer()).delete(`/api/fields/${fieldId}`).set("Cookie", adminCookie).expect(200);
    await request(app.getHttpServer()).post(`/api/admin/trash/field/${fieldId}/restore`).set("Cookie", adminCookie).send({}).expect(200);
    const fields = await request(app.getHttpServer()).get(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie).expect(200);
    expect(fields.body.some((field: { id: string }) => field.id === fieldId)).toBe(true);
  });

  it("restores and permanently purges a removed Attachment with optimistic versioning", async () => {
    const created = await request(app.getHttpServer()).post(`/api/tables/${tableId}/records`).set("Cookie", adminCookie).send({ data: { [primaryFieldId]: "attachment lifecycle" } }).expect(201);
    const attachmentRecordId = created.body.id as string;
    const uploaded = await request(app.getHttpServer()).post(`/api/records/${attachmentRecordId}/fields/${attachmentFieldId}/attachments`).set("Cookie", adminCookie).field("version", "1").attach("files", Buffer.from("trash_audit attachment bytes"), { filename: "trash_audit.txt", contentType: "text/plain" }).expect(200);
    const attachmentId = uploaded.body.attachments[attachmentFieldId][0].id as string;
    await request(app.getHttpServer()).delete(`/api/records/${attachmentRecordId}/fields/${attachmentFieldId}/attachments/${attachmentId}?version=2`).set("Cookie", adminCookie).expect(200);
    await request(app.getHttpServer()).post(`/api/admin/trash/attachment/${attachmentId}/restore`).set("Cookie", adminCookie).send({ expectedRecordVersion: "3" }).expect(200).expect((response) => expect(response.body.version).toBe(4));
    await request(app.getHttpServer()).get(`/api/attachments/${attachmentId}/download`).set("Cookie", adminCookie).expect(200);
    await request(app.getHttpServer()).delete(`/api/records/${attachmentRecordId}/fields/${attachmentFieldId}/attachments/${attachmentId}?version=4`).set("Cookie", adminCookie).expect(200);
    const stored = await prisma.attachment.findUniqueOrThrow({ where: { id: attachmentId } });
    const absolutePath = `${process.env.FILE_STORAGE_ROOT}/${stored.storagePath}`;
    await request(app.getHttpServer()).post(`/api/admin/trash/attachment/${attachmentId}/purge`).set("Cookie", adminCookie).send({ confirmation: "PERMANENT_DELETE" }).expect(200);
    expect(await prisma.attachment.findUnique({ where: { id: attachmentId } })).toBeNull();
    await expect(stat(absolutePath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("requires explicit purge confirmation and preserves audit after record purge", async () => {
    const record = await request(app.getHttpServer()).post(`/api/tables/${tableId}/records`).set("Cookie", adminCookie).send({ data: { [primaryFieldId]: "purge me", [fieldId]: "audit" } }).expect(201);
    const id = record.body.id as string;
    await request(app.getHttpServer()).delete(`/api/records/${id}?version=1`).set("Cookie", adminCookie).expect(200);
    await request(app.getHttpServer()).post(`/api/admin/trash/record/${id}/purge`).set("Cookie", adminCookie).send({}).expect(400).expect((response) => expect(response.body.code).toBe("PURGE_CONFIRMATION_REQUIRED"));
    await request(app.getHttpServer()).post(`/api/admin/trash/record/${id}/purge`).set("Cookie", adminCookie).send({ confirmation: "PERMANENT_DELETE" }).expect(200);
    expect(await prisma.record.findUnique({ where: { id } })).toBeNull();
    const audit = await request(app.getHttpServer()).get("/api/admin/audit-logs").set("Cookie", adminCookie).query({ search: "purge me" }).expect(200);
    expect(audit.body.items.some((item: { recordId: string | null }) => item.recordId === id)).toBe(true);
  });

  it("blocks table purge while any Record row remains and purges an empty deleted table", async () => {
    await request(app.getHttpServer()).delete(`/api/tables/${tableId}`).set("Cookie", adminCookie).expect(200);
    await request(app.getHttpServer()).post(`/api/admin/trash/table/${tableId}/purge`).set("Cookie", adminCookie).send({ confirmation: "PERMANENT_DELETE" }).expect(409).expect((response) => expect(response.body.code).toBe("TRASH_RESOURCE_NOT_EMPTY"));
    await request(app.getHttpServer()).post(`/api/admin/trash/table/${tableId}/restore`).set("Cookie", adminCookie).send({}).expect(200);

    const empty = await request(app.getHttpServer()).post("/api/tables").set("Cookie", adminCookie).send({ name: `Trash and audit Empty ${suffix}` }).expect(201);
    await request(app.getHttpServer()).delete(`/api/tables/${empty.body.id}`).set("Cookie", adminCookie).expect(200);
    await request(app.getHttpServer()).post(`/api/admin/trash/table/${empty.body.id}/purge`).set("Cookie", adminCookie).send({ confirmation: "PERMANENT_DELETE" }).expect(200);
    expect(await prisma.dataTable.findUnique({ where: { id: empty.body.id as string } })).toBeNull();
  });
});
