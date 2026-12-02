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

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing Formulas integration environment: ${name}`);
  return value;
}

const databaseUrl = required("DATABASE_URL");
const adminUsername = "admin";
const adminPassword = "admin";
const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
const normalUsername = `formulas_user_${suffix}`;
const normalPassword = `Formulas-${randomUUID()}`;
const prisma = new PrismaClient({ adapter: new PrismaPg(databaseUrl) });

function cookie(response: Response): string {
  const values = response.headers["set-cookie"];
  if (!Array.isArray(values) || !values[0]) throw new Error("Missing session cookie");
  return values[0].split(";", 1)[0]!;
}

describe("Formulas Formula integration", () => {
  let app: INestApplication;
  let adminCookie: string;
  let userCookie: string;
  let userId: string;
  let tableId: string;
  let targetTableId: string;
  let primaryFieldId: string;
  let numberFieldId: string;
  let divisorFieldId: string;
  let checkboxFieldId: string;
  let dateFieldId: string;
  let selectFieldId: string;
  let relationFieldId: string;
  let optionId: string;
  let formulaNumberId: string;
  let formulaCurrencyId: string;
  let formulaCheckboxId: string;
  let formulaDateId: string;
  let formulaTextId: string;
  let formulaChainId: string;
  let errorFormulaId: string;
  let recordId: string;

  const server = () => app.getHttpServer();
  const ref = (fieldId: string): string => `FIELD("${fieldId}")`;
  const createField = async (name: string, fieldType: string, config?: Record<string, unknown>) => {
    const response = await request(server()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie).send({ name, fieldType, ...(config ? { config } : {}) }).expect(201);
    return response.body as { id: string; fieldType: string; config: Record<string, unknown>; readonly: boolean; required: boolean; uniqueValue: boolean };
  };
  const createFormula = (name: string, expression: string, resultType: string, extra: Record<string, unknown> = {}) =>
    request(server()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie).send({ name, fieldType: "formula", config: { expression, resultType, ...extra } });

  async function login(username: string, password: string): Promise<string> {
    return cookie(await request(server()).post("/api/auth/login").send({ username, password }).expect(200));
  }

  beforeAll(async () => {
    await prisma.$connect();
    const admin = await prisma.user.findFirstOrThrow({ where: { username: adminUsername, deletedAt: null } });
    await prisma.user.update({ where: { id: admin.id }, data: { mustChangePassword: false } });
    const user = await prisma.user.create({ data: { username: normalUsername, displayName: "Formulas User", passwordHash: await hashPassword(normalPassword), mustChangePassword: false } });
    userId = user.id;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    adminCookie = await login(adminUsername, adminPassword);

    const table = await request(server()).post("/api/tables").set("Cookie", adminCookie).send({ name: `Formulas Formula ${suffix}` }).expect(201);
    tableId = table.body.id as string;
    primaryFieldId = table.body.primaryFieldId as string;
    const target = await request(server()).post("/api/tables").set("Cookie", adminCookie).send({ name: `Formulas Target ${suffix}` }).expect(201);
    targetTableId = target.body.id as string;
    numberFieldId = (await createField("数量", "number", { precision: 2 })).id;
    divisorFieldId = (await createField("除数", "number")).id;
    checkboxFieldId = (await createField("启用", "checkbox")).id;
    dateFieldId = (await createField("日期", "date")).id;
    selectFieldId = (await createField("状态", "single_select")).id;
    await createField("标签", "multi_select");
    relationFieldId = (await createField("关联", "relation", { targetTableId, multiple: false })).id;
    const option = await request(server()).post(`/api/fields/${selectFieldId}/options`).set("Cookie", adminCookie).send({ label: "待处理", color: "green" }).expect(201);
    optionId = option.body.id as string;

    const formulaNumber = await (createFormula("计算数量", `${ref(numberFieldId)} * 2`, "number", { precision: 0 })).expect(201);
    formulaNumberId = formulaNumber.body.id as string;
    const formulaCurrency = await (createFormula("计算金额", `${ref(numberFieldId)} * 1.5`, "currency", { currency: "CNY", precision: 2 })).expect(201);
    formulaCurrencyId = formulaCurrency.body.id as string;
    formulaCheckboxId = (await (createFormula("计算状态", ref(checkboxFieldId), "checkbox")).expect(201)).body.id as string;
    formulaDateId = (await (createFormula("计算日期", ref(dateFieldId), "date")).expect(201)).body.id as string;
    formulaTextId = (await (createFormula("计算文本", ref(selectFieldId), "text")).expect(201)).body.id as string;
    formulaChainId = (await (createFormula("链式计算", `${ref(formulaNumberId)} * 0.5`, "number")).expect(201)).body.id as string;
    errorFormulaId = (await (createFormula("错误计算", `${ref(numberFieldId)} / ${ref(divisorFieldId)}`, "number")).expect(201)).body.id as string;
    await prisma.tablePermission.create({ data: { userId, tableId, permission: "view" } });
    userCookie = await login(normalUsername, normalPassword);
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it("protects the validation endpoint and performs no database write", async () => {
    const before = await prisma.dataField.count({ where: { tableId, deletedAt: null } });
    await request(server()).post(`/api/tables/${tableId}/formulas/validate`).send({ config: { expression: "1 + 1", resultType: "number" } }).expect(401);
    await request(server()).post(`/api/tables/${tableId}/formulas/validate`).set("Cookie", userCookie).send({ config: { expression: "1 + 1", resultType: "number" } }).expect(403);
    const response = await request(server()).post(`/api/tables/${tableId}/formulas/validate`).set("Cookie", adminCookie).send({ config: { expression: `${ref(numberFieldId)} * 3`, resultType: "number" } }).expect(200);
    expect(response.body).toMatchObject({ valid: true, resultType: "number", dependencies: [{ fieldId: numberFieldId }] });
    await request(server()).post(`/api/tables/${tableId}/formulas/validate`).set("Cookie", adminCookie).send({ config: { expression: "1 +", resultType: "number" } }).expect(400);
    await request(server()).post(`/api/tables/${tableId}/formulas/validate`).set("Cookie", adminCookie).send({ config: { expression: ref(relationFieldId), resultType: "text" } }).expect(400).expect((res) => expect(res.body.code).toBe("FORMULA_FIELD_TYPE_NOT_SUPPORTED"));
    expect(await prisma.dataField.count({ where: { tableId, deletedAt: null } })).toBe(before);
  });

  it("supports all basic source fields and enforces computed metadata flags", async () => {
    const fields = await request(server()).get(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie).expect(200);
    const formula = fields.body.find((field: { id: string }) => field.id === formulaNumberId);
    expect(formula).toMatchObject({ fieldType: "formula", readonly: true, required: false, uniqueValue: false, config: { resultType: "number", precision: 0 } });
    for (const payload of [
      { name: "必填公式", fieldType: "formula", required: true, config: { expression: "1", resultType: "number" } },
      { name: "可写公式", fieldType: "formula", readonly: false, config: { expression: "1", resultType: "number" } },
      { name: "唯一公式", fieldType: "formula", uniqueValue: true, config: { expression: "1", resultType: "number" } },
    ]) await request(server()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie).send(payload).expect(400);
  });

  it("materializes chain values for each record without persisting formula keys", async () => {
    const response = await request(server()).post(`/api/tables/${tableId}/records`).set("Cookie", adminCookie).send({ data: {
      [primaryFieldId]: "Formula Row", [numberFieldId]: 3, [divisorFieldId]: 0,
      [checkboxFieldId]: true, [dateFieldId]: "2026-08-10", [selectFieldId]: optionId,
    } }).expect(201);
    recordId = response.body.id as string;
    expect(response.body.data).toMatchObject({ [formulaNumberId]: 6, [formulaCurrencyId]: 4.5, [formulaCheckboxId]: true, [formulaDateId]: "2026-08-10", [formulaTextId]: "待处理", [formulaChainId]: 3 });
    expect(response.body.data[errorFormulaId]).toBeNull();
    expect(response.body.formulaErrors[errorFormulaId]).toMatchObject({ code: "FORMULA_DIVISION_BY_ZERO" });
    const stored = await prisma.record.findUniqueOrThrow({ where: { id: recordId } });
    expect(stored.data).not.toHaveProperty(formulaNumberId);
    expect(stored.data).not.toHaveProperty(formulaChainId);
    const listed = await request(server()).get(`/api/tables/${tableId}/records`).set("Cookie", adminCookie).expect(200);
    expect(listed.body.items.find((item: { id: string }) => item.id === recordId).data[formulaNumberId]).toBe(6);
  });

  it("rejects all direct formula writes, including cell and batch paths", async () => {
    await request(server()).patch(`/api/records/${recordId}`).set("Cookie", adminCookie).send({ version: 1, data: { [formulaNumberId]: 99 } }).expect(400).expect((res) => expect(res.body.code).toBe("FIELD_TYPE_NOT_WRITABLE"));
    await request(server()).patch(`/api/records/${recordId}/cells/${formulaNumberId}`).set("Cookie", adminCookie).send({ version: 1, value: 99 }).expect(400).expect((res) => expect(res.body.code).toBe("FIELD_TYPE_NOT_WRITABLE"));
    await request(server()).post(`/api/tables/${tableId}/records/batch-write`).set("Cookie", adminCookie).send({ updates: [{ id: recordId, version: 1, data: { [formulaNumberId]: 99 } }], creates: [] }).expect(400).expect((res) => expect(res.body.code).toBe("FIELD_TYPE_NOT_WRITABLE"));
    expect((await prisma.record.findUniqueOrThrow({ where: { id: recordId } })).data).not.toHaveProperty(formulaNumberId);
  });

  it("preserves Field-ID dependencies across renames and blocks cycles and dependency deletes", async () => {
    await request(server()).patch(`/api/fields/${numberFieldId}`).set("Cookie", adminCookie).send({ name: "数量A" }).expect(200);
    const current = await request(server()).get(`/api/records/${recordId}`).set("Cookie", adminCookie).expect(200);
    expect(current.body.data[formulaNumberId]).toBe(6);
    const before = await prisma.dataField.findUniqueOrThrow({ where: { id: formulaNumberId } });
    await request(server()).patch(`/api/fields/${formulaNumberId}`).set("Cookie", adminCookie).send({ config: { expression: `${ref(formulaChainId)} * 2`, resultType: "number" } }).expect(409).expect((res) => expect(res.body.code).toBe("FORMULA_CYCLE_DETECTED"));
    expect((await prisma.dataField.findUniqueOrThrow({ where: { id: formulaNumberId } })).config).toEqual(before.config);
    await request(server()).delete(`/api/fields/${numberFieldId}`).set("Cookie", adminCookie).expect(409).expect((res) => expect(res.body.code).toBe("FIELD_IN_USE"));
    await request(server()).delete(`/api/fields/${formulaNumberId}`).set("Cookie", adminCookie).expect(409).expect((res) => expect(res.body.code).toBe("FIELD_IN_USE"));
  });

  it("supports permission-aware reads while normal users cannot change Formula metadata", async () => {
    await request(server()).get(`/api/tables/${tableId}/fields`).set("Cookie", userCookie).expect(200);
    await request(server()).get(`/api/tables/${tableId}/records`).set("Cookie", userCookie).expect(200);
    await request(server()).post(`/api/tables/${tableId}/fields`).set("Cookie", userCookie).send({ name: "拒绝", fieldType: "formula", config: { expression: "1", resultType: "number" } }).expect(403);
    await request(server()).patch(`/api/fields/${formulaCurrencyId}`).set("Cookie", userCookie).send({ name: "拒绝" }).expect(403);
    await request(server()).post(`/api/tables/${tableId}/formulas/validate`).set("Cookie", userCookie).send({ config: { expression: "1", resultType: "number" } }).expect(403);
  });
});
