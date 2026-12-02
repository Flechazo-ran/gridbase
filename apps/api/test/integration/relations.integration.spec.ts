import { randomUUID } from "node:crypto";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaPg } from "@prisma/adapter-pg";
import request, { type Response } from "supertest";

import { AppModule } from "../../src/app.module";
import { configureApp } from "../../src/app.setup";
import { PrismaClient } from "../../src/generated/prisma/client";
import { hashPassword } from "../../src/modules/auth/auth.crypto";

jest.setTimeout(120_000);
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Missing DATABASE_URL");
const prisma = new PrismaClient({ adapter: new PrismaPg(databaseUrl) });
const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
const userPassword = `Relations-${randomUUID()}`;
function cookie(response: Response): string {
  const values = response.headers["set-cookie"];
  if (!Array.isArray(values) || !values[0]) throw new Error("Missing session cookie");
  return values[0].split(";", 1)[0]!;
}

describe("Relations Relation integration", () => {
  let app: INestApplication;
  let adminCookie: string;
  let userCookie: string;
  let userId: string;
  let sourceTableId: string;
  let targetTableId: string;
  let relationFieldId: string;
  let multiRelationFieldId: string;
  let sourcePrimaryFieldId: string;
  let alphaId: string;
  let betaId: string;
  let sourceRecordId: string;

  const server = () => app.getHttpServer();
  beforeAll(async () => {
    await prisma.$connect();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    const admin = await prisma.user.findFirstOrThrow({ where: { isAdmin: true, deletedAt: null } });
    await prisma.user.update({ where: { id: admin.id }, data: { mustChangePassword: false } });
    const user = await prisma.user.create({ data: { username: `relations_user_${suffix}`, displayName: "Relations User", passwordHash: await hashPassword(userPassword), mustChangePassword: false } });
    userId = user.id;
    adminCookie = cookie(await request(server()).post("/api/auth/login").send({ username: admin.username, password: "admin" }).expect(200));
    userCookie = cookie(await request(server()).post("/api/auth/login").send({ username: user.username, password: userPassword }).expect(200));
    const target = await request(server()).post("/api/tables").set("Cookie", adminCookie).send({ name: `Relations Target ${suffix}` }).expect(201);
    const source = await request(server()).post("/api/tables").set("Cookie", adminCookie).send({ name: `Relations Source ${suffix}` }).expect(201);
    targetTableId = target.body.id as string;
    sourceTableId = source.body.id as string;
    sourcePrimaryFieldId = source.body.primaryFieldId as string;
    await prisma.tablePermission.createMany({ data: [{ userId, tableId: sourceTableId, permission: "edit" }, { userId, tableId: targetTableId, permission: "view" }] });
    const alpha = await request(server()).post(`/api/tables/${targetTableId}/records`).set("Cookie", adminCookie).send({ data: { [target.body.primaryFieldId]: "Alpha" } }).expect(201);
    const beta = await request(server()).post(`/api/tables/${targetTableId}/records`).set("Cookie", adminCookie).send({ data: { [target.body.primaryFieldId]: "Beta" } }).expect(201);
    alphaId = alpha.body.id as string;
    betaId = beta.body.id as string;
    const relation = await request(server()).post(`/api/tables/${sourceTableId}/fields`).set("Cookie", adminCookie).send({ name: "关联", fieldType: "relation", config: { targetTableId, multiple: false } }).expect(201);
    const multi = await request(server()).post(`/api/tables/${sourceTableId}/fields`).set("Cookie", adminCookie).send({ name: "多关联", fieldType: "relation", config: { targetTableId, multiple: true } }).expect(201);
    relationFieldId = relation.body.id as string;
    multiRelationFieldId = multi.body.id as string;
  });

  it("creates normalized relation edges and materializes display metadata", async () => {
    const response = await request(server()).post(`/api/tables/${sourceTableId}/records`).set("Cookie", userCookie).send({ data: { [sourcePrimaryFieldId]: "Source Record", [relationFieldId]: alphaId, [multiRelationFieldId]: [betaId, alphaId] } }).expect(201);
    sourceRecordId = response.body.id as string;
    expect(response.body.data[relationFieldId]).toBe(alphaId);
    expect(response.body.data[multiRelationFieldId]).toEqual([betaId, alphaId]);
    expect(response.body.relationDisplay[relationFieldId].values[0].label).toBe("Alpha");
    expect((await prisma.record.findUniqueOrThrow({ where: { id: response.body.id } })).data).not.toHaveProperty(relationFieldId);
    const edges = await prisma.recordRelation.findMany({ where: { sourceRecordId: response.body.id, deletedAt: null }, orderBy: [{ sourceFieldId: "asc" }, { position: "asc" }] });
    expect(edges).toHaveLength(3);
    expect(edges.filter((edge) => edge.sourceFieldId === multiRelationFieldId).map((edge) => edge.position)).toEqual([0, 1]);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { recordId: response.body.id, metadata: { path: ["eventType"], equals: "RECORD_CREATED" } } });
    expect(audit.afterData).toMatchObject({ data: { [relationFieldId]: alphaId, [multiRelationFieldId]: [betaId, alphaId] } });
  });

  it("rejects wrong target records and supports server-side picker search", async () => {
    const other = await request(server()).post("/api/tables").set("Cookie", adminCookie).send({ name: `Relations Other ${suffix}` }).expect(201);
    const otherRecord = await request(server()).post(`/api/tables/${other.body.id}/records`).set("Cookie", adminCookie).send({ data: { [other.body.primaryFieldId]: "Other" } }).expect(201);
    await request(server()).post(`/api/tables/${sourceTableId}/records`).set("Cookie", userCookie).send({ data: { [relationFieldId]: otherRecord.body.id } }).expect(400).expect((response) => expect(response.body.code).toBe("RELATION_TARGET_TABLE_MISMATCH"));
    const options = await request(server()).get(`/api/fields/${relationFieldId}/relation-options?search=alp&limit=1`).set("Cookie", userCookie).expect(200);
    expect(options.body.items[0]).toMatchObject({ recordId: alphaId, label: "Alpha", isDeleted: false });
    expect(options.body).toMatchObject({ total: 1, limit: 1, offset: 0 });
    const search = await request(server()).get(`/api/tables/${sourceTableId}/records?search=alpha`).set("Cookie", userCookie).expect(200);
    expect(search.body.items.map((item: { id: string }) => item.id)).toContain(sourceRecordId);
    await prisma.tablePermission.deleteMany({ where: { userId, tableId: targetTableId } });
    await request(server()).get(`/api/fields/${relationFieldId}/relation-options`).set("Cookie", userCookie).expect(403);
    await request(server()).get(`/api/records/${sourceRecordId}`).set("Cookie", userCookie).expect(200).expect((response) => {
      expect(response.body.data).not.toHaveProperty(relationFieldId);
      expect(response.body.relationDisplay[relationFieldId]).toEqual({ accessible: false, values: [] });
    });
    await request(server()).get(`/api/tables/${sourceTableId}/records?search=alpha`).set("Cookie", userCookie).expect(200).expect((response) => expect(response.body.items).toHaveLength(0));
    await request(server()).patch(`/api/records/${sourceRecordId}/cells/${relationFieldId}`).set("Cookie", userCookie).send({ version: 1, value: betaId }).expect(403).expect((response) => expect(response.body.code).toBe("RELATION_TARGET_FORBIDDEN"));
    await prisma.tablePermission.create({ data: { userId, tableId: targetTableId, permission: "view" } });
  });

  it("updates relation with one version increment and preserves ordering", async () => {
    const created = await request(server()).post(`/api/tables/${sourceTableId}/records`).set("Cookie", adminCookie).send({ data: { [multiRelationFieldId]: [alphaId, betaId] } }).expect(201);
    const updated = await request(server()).patch(`/api/records/${created.body.id}`).set("Cookie", adminCookie).send({ version: created.body.version, data: { [multiRelationFieldId]: [betaId] } }).expect(200);
    expect(updated.body.version).toBe(created.body.version + 1);
    expect(updated.body.data[multiRelationFieldId]).toEqual([betaId]);
    expect(await prisma.recordRelation.count({ where: { sourceRecordId: created.body.id, sourceFieldId: multiRelationFieldId, deletedAt: null } })).toBe(1);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { recordId: created.body.id, metadata: { path: ["eventType"], equals: "RECORD_UPDATED" } }, orderBy: { id: "desc" } });
    expect(audit.beforeData).toMatchObject({ data: { [multiRelationFieldId]: [alphaId, betaId] } });
    expect(audit.afterData).toMatchObject({ data: { [multiRelationFieldId]: [betaId] } });
  });

  it("validates relation metadata, target lifecycle, and table dependencies", async () => {
    await request(server()).post(`/api/tables/${sourceTableId}/fields`).set("Cookie", userCookie).send({ name: "Forbidden relation", fieldType: "relation", config: { targetTableId, multiple: false } }).expect(403);
    await request(server()).post(`/api/tables/${sourceTableId}/fields`).set("Cookie", adminCookie).send({ name: "Unique relation", fieldType: "relation", uniqueValue: true, config: { targetTableId, multiple: false } }).expect(400).expect((response) => expect(response.body.code).toBe("RELATION_UNIQUE_NOT_SUPPORTED"));
    await request(server()).patch(`/api/fields/${relationFieldId}`).set("Cookie", adminCookie).send({ config: { multiple: false, targetTableId } }).expect(200);
    await request(server()).patch(`/api/fields/${relationFieldId}`).set("Cookie", adminCookie).send({ config: { targetTableId: sourceTableId, multiple: false } }).expect(400).expect((response) => expect(response.body.code).toBe("RELATION_CONFIG_IMMUTABLE"));
    await request(server()).patch(`/api/tables/${sourceTableId}/primary-field`).set("Cookie", adminCookie).send({ fieldId: relationFieldId }).expect(400).expect((response) => expect(response.body.code).toBe("INVALID_PRIMARY_FIELD_TYPE"));
    await request(server()).delete(`/api/tables/${targetTableId}`).set("Cookie", adminCookie).expect(409).expect((response) => expect(response.body.code).toBe("TABLE_IN_USE"));

    const required = await request(server()).post(`/api/tables/${sourceTableId}/fields`).set("Cookie", adminCookie).send({ name: "Required relation", fieldType: "relation", required: true, config: { targetTableId, multiple: false } }).expect(201);
    await request(server()).post(`/api/tables/${sourceTableId}/records`).set("Cookie", adminCookie).send({ data: { [sourcePrimaryFieldId]: "Missing required" } }).expect(400).expect((response) => expect(response.body.code).toBe("REQUIRED_FIELD_MISSING"));
    await request(server()).delete(`/api/fields/${required.body.id as string}`).set("Cookie", adminCookie).expect(200);

    const self = await request(server()).post(`/api/tables/${sourceTableId}/fields`).set("Cookie", adminCookie).send({ name: "Self relation", fieldType: "relation", config: { targetTableId: sourceTableId, multiple: false } }).expect(201);
    await request(server()).post(`/api/tables/${sourceTableId}/records`).set("Cookie", adminCookie).send({ data: { [sourcePrimaryFieldId]: "Self source", [self.body.id as string]: sourceRecordId } }).expect(201);
  });

  it("preserves deleted targets and field history while excluding picker rows", async () => {
    const created = await request(server()).post(`/api/tables/${sourceTableId}/records`).set("Cookie", adminCookie).send({ data: { [relationFieldId]: betaId } }).expect(201);
    const beta = await prisma.record.findUniqueOrThrow({ where: { id: betaId } });
    await request(server()).delete(`/api/records/${betaId}?version=${Number(beta.version)}`).set("Cookie", adminCookie).expect(200);
    await request(server()).get(`/api/records/${created.body.id as string}`).set("Cookie", adminCookie).expect(200).expect((response) => {
      expect(response.body.relationDisplay[relationFieldId].values[0]).toMatchObject({ recordId: betaId, label: "Beta", isDeleted: true });
    });
    await request(server()).get(`/api/fields/${relationFieldId}/relation-options?search=Beta`).set("Cookie", adminCookie).expect(200).expect((response) => expect(response.body.items).toHaveLength(0));
    await request(server()).get(`/api/tables/${sourceTableId}/records?search=beta`).set("Cookie", adminCookie).expect(200).expect((response) => expect(response.body.items.map((item: { id: string }) => item.id)).toContain(created.body.id));
    await request(server()).patch(`/api/records/${created.body.id as string}`).set("Cookie", adminCookie).send({ version: created.body.version, data: { [relationFieldId]: null } }).expect(200);
    await request(server()).patch(`/api/records/${created.body.id as string}`).set("Cookie", adminCookie).send({ version: created.body.version + 1, data: { [relationFieldId]: betaId } }).expect(400).expect((response) => expect(response.body.code).toBe("RELATION_TARGET_DELETED"));

    const disposable = await request(server()).post(`/api/tables/${sourceTableId}/fields`).set("Cookie", adminCookie).send({ name: "Disposable relation", fieldType: "relation", config: { targetTableId, multiple: false } }).expect(201);
    const withEdge = await request(server()).post(`/api/tables/${sourceTableId}/records`).set("Cookie", adminCookie).send({ data: { [disposable.body.id as string]: alphaId } }).expect(201);
    await request(server()).delete(`/api/fields/${disposable.body.id as string}`).set("Cookie", adminCookie).expect(200);
    await request(server()).get(`/api/records/${withEdge.body.id as string}`).set("Cookie", adminCookie).expect(200).expect((response) => expect(response.body.data).not.toHaveProperty(disposable.body.id));
    expect(await prisma.recordRelation.count({ where: { sourceRecordId: withEdge.body.id, sourceFieldId: disposable.body.id } })).toBe(1);
  });

  it("keeps relation and ordinary updates under one optimistic version lock", async () => {
    const created = await request(server()).post(`/api/tables/${sourceTableId}/records`).set("Cookie", adminCookie).send({ data: { [sourcePrimaryFieldId]: "Race", [relationFieldId]: alphaId } }).expect(201);
    const responses = await Promise.all([
      request(server()).patch(`/api/records/${created.body.id}/cells/${relationFieldId}`).set("Cookie", adminCookie).send({ version: 1, value: null }),
      request(server()).patch(`/api/records/${created.body.id}/cells/${sourcePrimaryFieldId}`).set("Cookie", adminCookie).send({ version: 1, value: "Race updated" }),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(responses.find((response) => response.status === 409)?.body.code).toBe("RECORD_VERSION_CONFLICT");
    expect((await prisma.record.findUniqueOrThrow({ where: { id: created.body.id } })).version).toBe(2n);
  });

  afterAll(async () => { await app.close(); await prisma.$disconnect(); });
});
