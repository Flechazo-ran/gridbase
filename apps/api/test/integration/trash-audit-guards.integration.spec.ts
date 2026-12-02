import { randomUUID } from "node:crypto";
import { unlink } from "node:fs/promises";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaPg } from "@prisma/adapter-pg";
import request, { type Response } from "supertest";

import { AppModule } from "../../src/app.module";
import { configureApp } from "../../src/app.setup";
import { PrismaClient } from "../../src/generated/prisma/client";
import { hashPassword } from "../../src/modules/auth/auth.crypto";

jest.setTimeout(180_000);

const prisma = new PrismaClient({ adapter: new PrismaPg(process.env.DATABASE_URL!) });
const suffix = randomUUID().replaceAll("-", "").slice(0, 8);

interface TableDto { id: string; name: string; primaryFieldId: string }
interface FieldDto { id: string; name: string; fieldType: string }
interface RecordDto { id: string; version: number; data: Record<string, unknown> }

function sessionCookie(response: Response): string {
  const values = response.headers["set-cookie"];
  if (!Array.isArray(values) || !values[0]) throw new Error("Missing session cookie");
  return values[0].split(";", 1)[0]!;
}

describe("Trash and audit lifecycle guards and audit security", () => {
  let app: INestApplication;
  let adminCookie: string;
  let normalCookie: string;
  let adminId: string;

  const server = () => app.getHttpServer();
  const createTable = async (name: string): Promise<TableDto> =>
    (await request(server()).post("/api/tables").set("Cookie", adminCookie).send({ name: `${name} ${suffix}` }).expect(201)).body as TableDto;
  const createField = async (tableId: string, input: Record<string, unknown>): Promise<FieldDto> =>
    (await request(server()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie).send(input).expect(201)).body as FieldDto;
  const createRecord = async (tableId: string, data: Record<string, unknown>): Promise<RecordDto> =>
    (await request(server()).post(`/api/tables/${tableId}/records`).set("Cookie", adminCookie).send({ data }).expect(201)).body as RecordDto;
  const purge = (resourceType: string, id: string) => request(server()).post(`/api/admin/trash/${resourceType}/${id}/purge`).set("Cookie", adminCookie).send({ confirmation: "PERMANENT_DELETE" });
  const restore = (resourceType: string, id: string, body: Record<string, unknown> = {}) => request(server()).post(`/api/admin/trash/${resourceType}/${id}/restore`).set("Cookie", adminCookie).send(body);

  beforeAll(async () => {
    await prisma.$connect();
    const admin = await prisma.user.findFirstOrThrow({ where: { username: "admin", deletedAt: null } });
    adminId = admin.id;
    await prisma.user.update({ where: { id: admin.id }, data: { mustChangePassword: false } });
    const password = `Normal-${randomUUID()}`;
    const normal = await prisma.user.create({ data: { username: `trash_audit_normal_${suffix}`, displayName: "Trash and audit Normal", passwordHash: await hashPassword(password), mustChangePassword: false } });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    adminCookie = sessionCookie(await request(server()).post("/api/auth/login").send({ username: "admin", password: "admin" }).expect(200));
    normalCookie = sessionCookie(await request(server()).post("/api/auth/login").send({ username: normal.username, password }).expect(200));
  });

  afterAll(async () => {
    if (app) await app.close();
    await prisma.$disconnect();
  });

  it("enforces admin-only access and exposes no Audit mutation route", async () => {
    await request(server()).get("/api/admin/trash").expect(401);
    await request(server()).get("/api/admin/audit-logs").expect(401);
    await request(server()).get("/api/admin/trash").set("Cookie", normalCookie).expect(403);
    await request(server()).get("/api/admin/audit-logs").set("Cookie", normalCookie).expect(403);
    await request(server()).get("/api/admin/audit-logs/1").set("Cookie", normalCookie).expect(403);
    await request(server()).post("/api/admin/audit-logs").set("Cookie", adminCookie).send({ action: "CREATE" }).expect(404);
    await request(server()).patch("/api/admin/audit-logs/1").set("Cookie", adminCookie).send({}).expect(404);
    await request(server()).delete("/api/admin/audit-logs/1").set("Cookie", adminCookie).expect(404);
  });

  it("lists every Trash resource with bounded stable pagination and safe metadata", async () => {
    const table = await createTable("Trash listing");
    const field = await createField(table.id, { name: "Deleted Field", fieldType: "text" });
    const attachmentField = await createField(table.id, { name: "Deleted Attachment", fieldType: "attachment", config: { multiple: true, maxFiles: 3 } });
    const view = (await request(server()).post(`/api/tables/${table.id}/views`).set("Cookie", adminCookie).send({ name: "Deleted View" }).expect(201)).body as { id: string };
    const record = await createRecord(table.id, { [table.primaryFieldId]: "safe-primary", [field.id]: "do-not-return-full-data" });
    const attachmentRecord = await createRecord(table.id, { [table.primaryFieldId]: "attachment-owner" });
    const uploaded = await request(server()).post(`/api/records/${attachmentRecord.id}/fields/${attachmentField.id}/attachments`).set("Cookie", adminCookie)
      .field("version", "1").attach("files", Buffer.from("safe file"), { filename: "trash-safe.txt", contentType: "text/plain" }).expect(200);
    const attachmentId = uploaded.body.attachments[attachmentField.id][0].id as string;
    await request(server()).delete(`/api/records/${record.id}?version=1`).set("Cookie", adminCookie).expect(200);
    await request(server()).delete(`/api/fields/${field.id}`).set("Cookie", adminCookie).expect(200);
    await request(server()).delete(`/api/views/${view.id}`).set("Cookie", adminCookie).expect(200);
    await request(server()).delete(`/api/records/${attachmentRecord.id}/fields/${attachmentField.id}/attachments/${attachmentId}?version=2`).set("Cookie", adminCookie).expect(200);
    const deletedTable = await createTable("Deleted Table");
    await request(server()).delete(`/api/tables/${deletedTable.id}`).set("Cookie", adminCookie).expect(200);

    const all = await request(server()).get("/api/admin/trash").set("Cookie", adminCookie).query({ search: "Deleted", page: 1, pageSize: 100 }).expect(200);
    const filteredTypes = new Set(all.body.items.map((item: { resourceType: string }) => item.resourceType));
    for (const type of ["table", "field", "view"]) expect(filteredTypes.has(type)).toBe(true);
    const unfiltered = await request(server()).get("/api/admin/trash").set("Cookie", adminCookie).query({ page: 1, pageSize: 100 }).expect(200);
    const types = new Set(unfiltered.body.items.map((item: { resourceType: string }) => item.resourceType));
    expect(types).toEqual(new Set(["table", "field", "record", "view", "attachment"]));
    const serialized = JSON.stringify(unfiltered.body);
    expect(serialized).not.toContain("do-not-return-full-data");
    expect(serialized).not.toMatch(/storagePath|storageKey|sha256|storedName/);
    const byTable = await request(server()).get("/api/admin/trash").set("Cookie", adminCookie).query({ resourceType: "record", tableId: table.id, pageSize: 1 }).expect(200);
    expect(byTable.body.items).toHaveLength(1);
    expect(byTable.body.total).toBe(1);
    const first = await request(server()).get("/api/admin/trash").set("Cookie", adminCookie).query({ page: 1, pageSize: 2 }).expect(200);
    const second = await request(server()).get("/api/admin/trash").set("Cookie", adminCookie).query({ page: 2, pageSize: 2 }).expect(200);
    expect(first.body.items).toHaveLength(2);
    expect(second.body.items).toHaveLength(2);
    expect(first.body.items.map((item: { resourceType: string; id: string }) => `${item.resourceType}:${item.id}`)).not.toEqual(expect.arrayContaining(second.body.items.map((item: { resourceType: string; id: string }) => `${item.resourceType}:${item.id}`)));
    await request(server()).get("/api/admin/trash").set("Cookie", adminCookie).query({ deletedFrom: "2026-08-11" }).expect(400).expect((response) => expect(response.body.code).toBe("INVALID_TRASH_QUERY"));
  });

  it("rejects Record restore for required, unique, deleted-table, and duplicate lifecycle conflicts", async () => {
    const requiredTable = await createTable("Required restore");
    const required = await createField(requiredTable.id, { name: "Required", fieldType: "text" });
    const missing = await createRecord(requiredTable.id, { [requiredTable.primaryFieldId]: "missing-required" });
    await request(server()).delete(`/api/records/${missing.id}?version=1`).set("Cookie", adminCookie).expect(200);
    await request(server()).patch(`/api/fields/${required.id}`).set("Cookie", adminCookie).send({ required: true }).expect(200);
    await restore("record", missing.id).expect(409).expect((response) => expect(response.body.code).toBe("TRASH_RESTORE_CONFLICT"));

    const uniqueTable = await createTable("Unique restore");
    const unique = await createField(uniqueTable.id, { name: "Code", fieldType: "text", uniqueValue: true });
    const first = await createRecord(uniqueTable.id, { [uniqueTable.primaryFieldId]: "first", [unique.id]: "X" });
    await request(server()).delete(`/api/records/${first.id}?version=1`).set("Cookie", adminCookie).expect(200);
    await createRecord(uniqueTable.id, { [uniqueTable.primaryFieldId]: "second", [unique.id]: "X" });
    await restore("record", first.id).expect(409).expect((response) => expect(response.body.code).toBe("UNIQUE_FIELD_CONFLICT"));
    expect((await prisma.record.findUniqueOrThrow({ where: { id: first.id } })).deletedAt).not.toBeNull();

    const tableDeleted = await createTable("Parent deleted");
    const child = await createRecord(tableDeleted.id, { [tableDeleted.primaryFieldId]: "child" });
    await request(server()).delete(`/api/records/${child.id}?version=1`).set("Cookie", adminCookie).expect(200);
    await request(server()).delete(`/api/tables/${tableDeleted.id}`).set("Cookie", adminCookie).expect(200);
    await restore("record", child.id).expect(409);
    await restore("table", tableDeleted.id).expect(200);
    await restore("record", child.id).expect(200);
    await restore("record", child.id).expect(409).expect((response) => expect(response.body.code).toBe("TRASH_RESOURCE_NOT_DELETED"));
  });

  it("serializes unique restore against create and purge against restore", async () => {
    const table = await createTable("Concurrent lifecycle");
    const unique = await createField(table.id, { name: "Unique", fieldType: "text", uniqueValue: true });
    const deleted = await createRecord(table.id, { [table.primaryFieldId]: "deleted", [unique.id]: "RACE" });
    await request(server()).delete(`/api/records/${deleted.id}?version=1`).set("Cookie", adminCookie).expect(200);
    const [restoreResponse, createResponse] = await Promise.all([
      restore("record", deleted.id),
      request(server()).post(`/api/tables/${table.id}/records`).set("Cookie", adminCookie).send({ data: { [table.primaryFieldId]: "created", [unique.id]: "RACE" } }),
    ]);
    expect([restoreResponse.status, createResponse.status].some((status) => status === 200 || status === 201)).toBe(true);
    expect([restoreResponse.status, createResponse.status].some((status) => status === 409)).toBe(true);

    const victim = await createRecord(table.id, { [table.primaryFieldId]: "purge-race", [unique.id]: "OTHER" });
    await request(server()).delete(`/api/records/${victim.id}?version=1`).set("Cookie", adminCookie).expect(200);
    const [purged, restored] = await Promise.all([purge("record", victim.id), restore("record", victim.id)]);
    expect([purged.status, restored.status].filter((status) => status === 200)).toHaveLength(1);
  });

  it("restores Tables without recursively restoring children and validates relation targets", async () => {
    const target = await createTable("Restore target");
    const source = await createTable("Restore source");
    await createField(source.id, { name: "Target", fieldType: "relation", config: { targetTableId: target.id, multiple: false } });
    const childField = await createField(source.id, { name: "Child Field", fieldType: "text" });
    const childView = (await request(server()).post(`/api/tables/${source.id}/views`).set("Cookie", adminCookie).send({ name: "Child View" }).expect(201)).body as { id: string };
    await prisma.tablePermission.create({ data: { userId: (await prisma.user.findFirstOrThrow({ where: { username: `trash_audit_normal_${suffix}` } })).id, tableId: source.id, permission: "view" } });
    await request(server()).delete(`/api/fields/${childField.id}`).set("Cookie", adminCookie).expect(200);
    await request(server()).delete(`/api/views/${childView.id}`).set("Cookie", adminCookie).expect(200);
    await request(server()).delete(`/api/tables/${source.id}`).set("Cookie", adminCookie).expect(200);
    await request(server()).delete(`/api/tables/${target.id}`).set("Cookie", adminCookie).expect(200);
    await restore("table", source.id).expect(409).expect((response) => expect(response.body.code).toBe("TRASH_RESTORE_DEPENDENCY_CONFLICT"));
    await restore("table", target.id).expect(200);
    await restore("table", source.id).expect(200);
    expect((await prisma.dataField.findUniqueOrThrow({ where: { id: childField.id } })).deletedAt).not.toBeNull();
    expect((await prisma.view.findUniqueOrThrow({ where: { id: childView.id } })).deletedAt).not.toBeNull();
    expect(await prisma.tablePermission.count({ where: { tableId: source.id } })).toBe(1);

    await request(server()).delete(`/api/tables/${source.id}`).set("Cookie", adminCookie).expect(200);
    await createTable("Restore source");
    await restore("table", source.id).expect(409).expect((response) => expect(response.body.code).toBe("TRASH_RESTORE_CONFLICT"));
  });

  it("validates Field historical data plus relation, Formula, Lookup, and Rollup dependencies", async () => {
    const table = await createTable("Field restore");
    const required = await createField(table.id, { name: "Required Field", fieldType: "text", required: true });
    await request(server()).delete(`/api/fields/${required.id}`).set("Cookie", adminCookie).expect(200);
    await createRecord(table.id, { [table.primaryFieldId]: "missing field" });
    await restore("field", required.id).expect(409).expect((response) => expect(response.body.code).toBe("FIELD_CONSTRAINT_CONFLICT"));

    const dependencyTable = await createTable("Formula dependency");
    const source = await createField(dependencyTable.id, { name: "Source", fieldType: "number", config: { precision: 0 } });
    const formula = await createField(dependencyTable.id, { name: "Formula", fieldType: "formula", readonly: true, config: { expression: `FIELD("${source.id}") + 1`, resultType: "number" } });
    await request(server()).delete(`/api/fields/${formula.id}`).set("Cookie", adminCookie).expect(200);
    await request(server()).delete(`/api/fields/${source.id}`).set("Cookie", adminCookie).expect(200);
    await restore("field", formula.id).expect(409).expect((response) => expect(response.body.code).toBe("TRASH_RESTORE_DEPENDENCY_CONFLICT"));

    const target = await createTable("Computed target");
    const relation = await createField(dependencyTable.id, { name: "Computed Relation", fieldType: "relation", config: { targetTableId: target.id, multiple: true } });
    const lookup = await createField(dependencyTable.id, { name: "Lookup", fieldType: "lookup", readonly: true, config: { relationFieldId: relation.id, targetFieldId: target.primaryFieldId } });
    const rollup = await createField(dependencyTable.id, { name: "Rollup", fieldType: "rollup", readonly: true, config: { relationFieldId: relation.id, aggregation: "count" } });
    await request(server()).delete(`/api/fields/${lookup.id}`).set("Cookie", adminCookie).expect(200);
    await request(server()).delete(`/api/fields/${rollup.id}`).set("Cookie", adminCookie).expect(200);
    await request(server()).delete(`/api/fields/${relation.id}`).set("Cookie", adminCookie).expect(200);
    await restore("field", lookup.id).expect(409);
    await restore("field", rollup.id).expect(409);
  });

  it("preserves View definitions and rejects a deleted semantic field", async () => {
    const table = await createTable("View restore");
    const filterField = await createField(table.id, { name: "Filter", fieldType: "text" });
    const sortField = await createField(table.id, { name: "Sort", fieldType: "number", config: { precision: 0 } });
    const view = (await request(server()).post(`/api/tables/${table.id}/views`).set("Cookie", adminCookie).send({
      name: "Saved definition",
      config: { filterConjunction: "all", hiddenFieldIds: [], fieldOrder: [filterField.id], columnWidths: { [filterField.id]: 180 }, frozenFieldIds: [filterField.id] },
      filters: [{ fieldId: filterField.id, operator: "contains", value: "needle" }],
      sorts: [{ fieldId: sortField.id, direction: "asc" }],
      groups: [],
    }).expect(201)).body as { id: string };
    await request(server()).delete(`/api/views/${view.id}`).set("Cookie", adminCookie).expect(200);
    await restore("view", view.id).expect(200);
    const restored = await request(server()).get(`/api/views/${view.id}`).set("Cookie", adminCookie).expect(200);
    expect(restored.body.filters).toEqual([expect.objectContaining({ fieldId: filterField.id, operator: "contains", value: "needle" })]);
    expect(restored.body.sorts).toEqual([expect.objectContaining({ fieldId: sortField.id, direction: "asc" })]);
    expect(restored.body.config.columnWidths[filterField.id]).toBe(180);
    await request(server()).delete(`/api/views/${view.id}`).set("Cookie", adminCookie).expect(200);
    await request(server()).delete(`/api/fields/${filterField.id}`).set("Cookie", adminCookie).expect(200);
    await restore("view", view.id).expect(409).expect((response) => expect(response.body.code).toBe("TRASH_RESTORE_DEPENDENCY_CONFLICT"));
  });

  it("enforces Attachment restore version, maxFiles, readonly, and missing-file guards", async () => {
    const table = await createTable("Attachment guards");
    const attachmentField = await createField(table.id, { name: "Files", fieldType: "attachment", config: { multiple: false, maxFiles: 1 } });
    const record = await createRecord(table.id, { [table.primaryFieldId]: "attachment" });
    const upload = (version: number, filename: string) => request(server()).post(`/api/records/${record.id}/fields/${attachmentField.id}/attachments`).set("Cookie", adminCookie)
      .field("version", String(version)).attach("files", Buffer.from(filename), { filename, contentType: "text/plain" });
    const first = await upload(1, "first.txt").expect(200);
    const firstId = first.body.attachments[attachmentField.id][0].id as string;
    await request(server()).delete(`/api/records/${record.id}/fields/${attachmentField.id}/attachments/${firstId}?version=2`).set("Cookie", adminCookie).expect(200);
    await restore("attachment", firstId, { expectedRecordVersion: "2" }).expect(409).expect((response) => expect(response.body.code).toBe("RECORD_VERSION_CONFLICT"));
    await upload(3, "second.txt").expect(200);
    await restore("attachment", firstId, { expectedRecordVersion: "4" }).expect(409).expect((response) => expect(response.body.code).toBe("ATTACHMENT_LIMIT_EXCEEDED"));

    const missingRecord = await createRecord(table.id, { [table.primaryFieldId]: "missing bytes" });
    const missingUpload = await request(server()).post(`/api/records/${missingRecord.id}/fields/${attachmentField.id}/attachments`).set("Cookie", adminCookie)
      .field("version", "1").attach("files", Buffer.from("missing"), { filename: "missing.txt", contentType: "text/plain" }).expect(200);
    const missingId = missingUpload.body.attachments[attachmentField.id][0].id as string;
    await request(server()).delete(`/api/records/${missingRecord.id}/fields/${attachmentField.id}/attachments/${missingId}?version=2`).set("Cookie", adminCookie).expect(200);
    const metadata = await prisma.attachment.findUniqueOrThrow({ where: { id: missingId } });
    await unlink(`${process.env.FILE_STORAGE_ROOT}/${metadata.storagePath}`);
    await restore("attachment", missingId, { expectedRecordVersion: "3" }).expect(409).expect((response) => expect(response.body.code).toBe("ATTACHMENT_FILE_MISSING"));

    const readonlyRecord = await createRecord(table.id, { [table.primaryFieldId]: "readonly" });
    const readonlyUpload = await request(server()).post(`/api/records/${readonlyRecord.id}/fields/${attachmentField.id}/attachments`).set("Cookie", adminCookie)
      .field("version", "1").attach("files", Buffer.from("readonly"), { filename: "readonly.txt", contentType: "text/plain" }).expect(200);
    const readonlyId = readonlyUpload.body.attachments[attachmentField.id][0].id as string;
    await request(server()).delete(`/api/records/${readonlyRecord.id}/fields/${attachmentField.id}/attachments/${readonlyId}?version=2`).set("Cookie", adminCookie).expect(200);
    await request(server()).patch(`/api/fields/${attachmentField.id}`).set("Cookie", adminCookie).send({ readonly: true }).expect(200);
    await restore("attachment", readonlyId, { expectedRecordVersion: "3" }).expect(409);
  });

  it("blocks inbound Relation purge without source mutation, then purges after unlink", async () => {
    const targetTable = await createTable("Purge target");
    const sourceTable = await createTable("Purge source");
    const relation = await createField(sourceTable.id, { name: "Targets", fieldType: "relation", config: { targetTableId: targetTable.id, multiple: true } });
    const target = await createRecord(targetTable.id, { [targetTable.primaryFieldId]: "target" });
    const source = await createRecord(sourceTable.id, { [sourceTable.primaryFieldId]: "source", [relation.id]: [target.id] });
    await request(server()).delete(`/api/records/${target.id}?version=1`).set("Cookie", adminCookie).expect(200);
    const blocked = await purge("record", target.id).expect(409);
    expect(blocked.body.code).toBe("TRASH_RESOURCE_IN_USE");
    expect(blocked.body.details).toMatchObject({ relationFieldIds: [relation.id], sourceTableIds: [sourceTable.id], count: 1 });
    expect(blocked.body.details).not.toHaveProperty("sourceRecordIds");
    expect((await prisma.record.findUniqueOrThrow({ where: { id: source.id } })).version).toBe(BigInt(1));
    await request(server()).patch(`/api/records/${source.id}`).set("Cookie", adminCookie).send({ version: 1, data: { [relation.id]: [] } }).expect(200);
    await purge("record", target.id).expect(200);
    expect(await prisma.record.findUnique({ where: { id: target.id } })).toBeNull();
  });

  it("enforces conservative Table/Field/View purge guards and cleans only safe metadata", async () => {
    const table = await createTable("Purge guards");
    const record = await createRecord(table.id, { [table.primaryFieldId]: "record remains" });
    await purge("table", table.id).expect(409).expect((response) => expect(response.body.code).toBe("TRASH_RESOURCE_NOT_DELETED"));
    await request(server()).delete(`/api/tables/${table.id}`).set("Cookie", adminCookie).expect(200);
    await purge("table", table.id).expect(409).expect((response) => expect(response.body.code).toBe("TRASH_RESOURCE_NOT_EMPTY"));
    expect(await prisma.record.count({ where: { id: record.id } })).toBe(1);

    const fieldTable = await createTable("Field purge");
    const select = await createField(fieldTable.id, { name: "Select", fieldType: "single_select" });
    const option = (await request(server()).post(`/api/fields/${select.id}/options`).set("Cookie", adminCookie).send({ label: "Option" }).expect(201)).body as { id: string };
    await request(server()).delete(`/api/fields/${select.id}`).set("Cookie", adminCookie).expect(200);
    await purge("field", select.id).expect(200);
    expect(await prisma.dataField.findUnique({ where: { id: select.id } })).toBeNull();
    expect(await prisma.fieldOption.findUnique({ where: { id: option.id } })).toBeNull();

    const viewField = await createField(fieldTable.id, { name: "View Field", fieldType: "text" });
    const view = (await request(server()).post(`/api/tables/${fieldTable.id}/views`).set("Cookie", adminCookie).send({ name: "Purge View", filters: [{ fieldId: viewField.id, operator: "contains", value: "x" }] }).expect(201)).body as { id: string };
    const fieldCount = await prisma.dataField.count({ where: { tableId: fieldTable.id } });
    await request(server()).delete(`/api/views/${view.id}`).set("Cookie", adminCookie).expect(200);
    await purge("view", view.id).expect(200);
    expect(await prisma.view.findUnique({ where: { id: view.id } })).toBeNull();
    expect(await prisma.viewFilter.count({ where: { viewId: view.id } })).toBe(0);
    expect(await prisma.dataField.count({ where: { tableId: fieldTable.id } })).toBe(fieldCount);
  });

  it("redacts nested Audit secrets, validates filters, and keeps purged-resource details", async () => {
    const row = await prisma.auditLog.create({ data: {
      userId: adminId,
      action: "UPDATE",
      beforeData: { nested: { passwordHash: "hash", sessionToken: "token", storageKey: "key", path: "/secret", sha256: "digest", safe: "visible" } },
      afterData: { authorization: "Bearer secret", cookie: "cookie", binary: "bytes" },
      metadata: { entityType: "record", eventType: "SECURITY_PROBE", resourceType: "record", displayName: `audit-safe-${suffix}`, secret: "secret" },
    } });
    const detail = await request(server()).get(`/api/admin/audit-logs/${row.id}`).set("Cookie", adminCookie).expect(200);
    const serialized = JSON.stringify(detail.body);
    expect(serialized).toContain("visible");
    expect(serialized).not.toMatch(/Bearer secret|\/secret|sessionToken":"token|storageKey":"key|passwordHash":"hash|sha256":"digest/);
    expect(detail.body.before.nested.passwordHash).toBe("[REDACTED]");
    expect(detail.body.metadata.secret).toBe("[REDACTED]");
    const searched = await request(server()).get("/api/admin/audit-logs").set("Cookie", adminCookie).query({ search: `audit-safe-${suffix}`, actorId: adminId, action: "UPDATE", resourceType: "record", pageSize: 1 }).expect(200);
    expect(searched.body.items).toHaveLength(1);
    expect(searched.body.items[0].id).toBe(row.id.toString());
    await request(server()).get("/api/admin/audit-logs").set("Cookie", adminCookie).query({ from: "2026-08-11" }).expect(400).expect((response) => expect(response.body.code).toBe("INVALID_AUDIT_QUERY"));
    await request(server()).get("/api/admin/audit-logs").set("Cookie", adminCookie).query({ from: "2026-08-12T00:00:00Z", to: "2026-08-11T00:00:00Z" }).expect(400).expect((response) => expect(response.body.code).toBe("INVALID_AUDIT_QUERY"));
  });
});
