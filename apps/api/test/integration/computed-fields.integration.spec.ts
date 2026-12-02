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
  if (!value) throw new Error(`Missing Computed fields integration environment: ${name}`);
  return value;
}

const databaseUrl = required("DATABASE_URL");
const adminUsername = "admin";
const adminPassword = "admin";
const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
const normalUsername = `computed_user_${suffix}`;
const normalPassword = `Computed fields-${randomUUID()}`;
const prisma = new PrismaClient({ adapter: new PrismaPg(databaseUrl) });

function cookie(response: Response): string {
  const values = response.headers["set-cookie"];
  if (!Array.isArray(values) || !values[0]) throw new Error("Missing session cookie");
  return values[0].split(";", 1)[0]!;
}

describe("Computed fields Lookup/Rollup integration", () => {
  let app: INestApplication;
  let adminCookie: string;
  let userCookie: string;
  let userId: string;
  let sourceTableId: string;
  let targetTableId: string;
  let sourcePrimaryId: string;
  let targetPrimaryId: string;
  let relationId: string;
  let singleRelationId: string;
  let numberId: string;
  let currencyId: string;
  let dateId: string;
  let checkboxId: string;
  let selectId: string;
  let multiId: string;
  let targetRelationId: string;
  let targetLookupId: string;
  let targetRollupId: string;
  let formulaId: string;
  let currencyFormulaId: string;
  let dateFormulaId: string;
  let errorFormulaId: string;
  let lookupOnlyFormulaId: string;
  let lookupTextId: string;
  let lookupNumberId: string;
  let lookupCurrencyId: string;
  let lookupDateId: string;
  let lookupCheckboxId: string;
  let lookupSelectId: string;
  let lookupSingleId: string;
  let lookupFormulaId: string;
  let lookupOnlyFormulaResultId: string;
  let lookupErrorId: string;
  let countId: string;
  let countNonEmptyId: string;
  let sumId: string;
  let sumCurrencyId: string;
  let sumFormulaId: string;
  let sumCurrencyFormulaId: string;
  let rollupErrorId: string;
  let averageId: string;
  let averageNumberId: string;
  let minId: string;
  let maxId: string;
  let minNumberId: string;
  let maxNumberId: string;
  let minCurrencyId: string;
  let maxCurrencyId: string;
  let maxDateId: string;
  let minDateFormulaId: string;
  let targetAId: string;
  let targetBId: string;
  let targetBlankId: string;
  let sourceRecordId: string;
  let blankSourceRecordId: string;
  let sourceVersion: number;

  const server = () => app.getHttpServer();
  const createField = async (tableId: string, name: string, fieldType: string, config?: Record<string, unknown>) => {
    const response = await request(server()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie)
      .send({ name, fieldType, ...(config ? { config } : {}) }).expect(201);
    return response.body as { id: string; config: Record<string, unknown>; computedMeta?: Record<string, unknown> };
  };
  const createComputed = (name: string, fieldType: "lookup" | "rollup", config: Record<string, unknown>) =>
    createField(sourceTableId, name, fieldType, config);
  const login = async (username: string, password: string): Promise<string> =>
    cookie(await request(server()).post("/api/auth/login").send({ username, password }).expect(200));

  beforeAll(async () => {
    await prisma.$connect();
    const admin = await prisma.user.findFirstOrThrow({ where: { username: adminUsername, deletedAt: null } });
    await prisma.user.update({ where: { id: admin.id }, data: { mustChangePassword: false } });
    userId = (await prisma.user.create({
      data: {
        username: normalUsername,
        displayName: "Computed fields User",
        passwordHash: await hashPassword(normalPassword),
        mustChangePassword: false,
      },
    })).id;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    adminCookie = await login(adminUsername, adminPassword);

    const source = await request(server()).post("/api/tables").set("Cookie", adminCookie)
      .send({ name: `Computed fields Source ${suffix}` }).expect(201);
    sourceTableId = source.body.id as string;
    sourcePrimaryId = source.body.primaryFieldId as string;
    const target = await request(server()).post("/api/tables").set("Cookie", adminCookie)
      .send({ name: `Computed fields Target ${suffix}` }).expect(201);
    targetTableId = target.body.id as string;
    targetPrimaryId = target.body.primaryFieldId as string;

    numberId = (await createField(targetTableId, "数量", "number", { precision: 0 })).id;
    currencyId = (await createField(targetTableId, "金额", "currency", { currency: "CNY", precision: 2 })).id;
    dateId = (await createField(targetTableId, "日期", "date", { includeTime: false, format: "YYYY-MM-DD" })).id;
    checkboxId = (await createField(targetTableId, "启用", "checkbox")).id;
    selectId = (await createField(targetTableId, "状态", "single_select")).id;
    multiId = (await createField(targetTableId, "标签", "multi_select")).id;
    targetRelationId = (await createField(targetTableId, "自关联", "relation", { targetTableId, multiple: true })).id;
    targetLookupId = (await createField(targetTableId, "嵌套查找", "lookup", {
      relationFieldId: targetRelationId, targetFieldId: targetPrimaryId,
    })).id;
    targetRollupId = (await createField(targetTableId, "嵌套汇总", "rollup", {
      relationFieldId: targetRelationId, aggregation: "count",
    })).id;
    const option = await request(server()).post(`/api/fields/${selectId}/options`).set("Cookie", adminCookie)
      .send({ label: "进行中", color: "green" }).expect(201);
    formulaId = (await createField(targetTableId, "双倍数量", "formula", {
      expression: `FIELD("${numberId}") * 2`, resultType: "number", precision: 0,
    })).id;
    currencyFormulaId = (await createField(targetTableId, "双倍金额", "formula", {
      expression: `FIELD("${currencyId}") * 2`, resultType: "currency", currency: "CNY", precision: 2,
    })).id;
    dateFormulaId = (await createField(targetTableId, "公式日期", "formula", {
      expression: `FIELD("${dateId}")`, resultType: "date", includeTime: false, format: "YYYY-MM-DD",
    })).id;
    errorFormulaId = (await createField(targetTableId, "错误公式", "formula", {
      expression: `FIELD("${numberId}") / 0`, resultType: "number", precision: 0,
    })).id;
    lookupOnlyFormulaId = (await createField(targetTableId, "仅查找公式", "formula", {
      expression: `FIELD("${numberId}")`, resultType: "number", precision: 0,
    })).id;

    relationId = (await createField(sourceTableId, "关联目标", "relation", { targetTableId, multiple: true })).id;
    singleRelationId = (await createField(sourceTableId, "单一目标", "relation", { targetTableId, multiple: false })).id;
    lookupTextId = (await createComputed("目标名称", "lookup", { relationFieldId: relationId, targetFieldId: targetPrimaryId })).id;
    lookupNumberId = (await createComputed("目标数量", "lookup", { relationFieldId: relationId, targetFieldId: numberId })).id;
    lookupCurrencyId = (await createComputed("目标金额", "lookup", { relationFieldId: relationId, targetFieldId: currencyId })).id;
    lookupDateId = (await createComputed("目标日期", "lookup", { relationFieldId: relationId, targetFieldId: dateId })).id;
    lookupCheckboxId = (await createComputed("目标启用", "lookup", { relationFieldId: relationId, targetFieldId: checkboxId })).id;
    lookupSelectId = (await createComputed("目标状态", "lookup", { relationFieldId: relationId, targetFieldId: selectId })).id;
    lookupSingleId = (await createComputed("单一名称", "lookup", { relationFieldId: singleRelationId, targetFieldId: targetPrimaryId })).id;
    lookupFormulaId = (await createComputed("目标计算", "lookup", { relationFieldId: relationId, targetFieldId: formulaId })).id;
    lookupOnlyFormulaResultId = (await createComputed("仅查找公式结果", "lookup", { relationFieldId: relationId, targetFieldId: lookupOnlyFormulaId })).id;
    lookupErrorId = (await createComputed("目标错误", "lookup", { relationFieldId: relationId, targetFieldId: errorFormulaId })).id;
    countId = (await createComputed("关联数量", "rollup", { relationFieldId: relationId, aggregation: "count" })).id;
    countNonEmptyId = (await createComputed("启用非空", "rollup", { relationFieldId: relationId, targetFieldId: checkboxId, aggregation: "count_non_empty" })).id;
    sumId = (await createComputed("数量总和", "rollup", { relationFieldId: relationId, targetFieldId: numberId, aggregation: "sum" })).id;
    sumCurrencyId = (await createComputed("金额总和", "rollup", { relationFieldId: relationId, targetFieldId: currencyId, aggregation: "sum" })).id;
    sumFormulaId = (await createComputed("公式总和", "rollup", { relationFieldId: relationId, targetFieldId: formulaId, aggregation: "sum" })).id;
    sumCurrencyFormulaId = (await createComputed("金额公式总和", "rollup", { relationFieldId: relationId, targetFieldId: currencyFormulaId, aggregation: "sum" })).id;
    rollupErrorId = (await createComputed("错误公式汇总", "rollup", { relationFieldId: relationId, targetFieldId: errorFormulaId, aggregation: "sum" })).id;
    averageId = (await createComputed("金额平均", "rollup", { relationFieldId: relationId, targetFieldId: currencyId, aggregation: "average" })).id;
    averageNumberId = (await createComputed("数量平均", "rollup", { relationFieldId: relationId, targetFieldId: numberId, aggregation: "average" })).id;
    minId = (await createComputed("最早日期", "rollup", { relationFieldId: relationId, targetFieldId: dateId, aggregation: "min" })).id;
    maxId = (await createComputed("最大计算", "rollup", { relationFieldId: relationId, targetFieldId: formulaId, aggregation: "max" })).id;
    minNumberId = (await createComputed("最小数量", "rollup", { relationFieldId: relationId, targetFieldId: numberId, aggregation: "min" })).id;
    maxNumberId = (await createComputed("最大数量", "rollup", { relationFieldId: relationId, targetFieldId: numberId, aggregation: "max" })).id;
    minCurrencyId = (await createComputed("最小金额", "rollup", { relationFieldId: relationId, targetFieldId: currencyId, aggregation: "min" })).id;
    maxCurrencyId = (await createComputed("最大金额", "rollup", { relationFieldId: relationId, targetFieldId: currencyId, aggregation: "max" })).id;
    maxDateId = (await createComputed("最晚日期", "rollup", { relationFieldId: relationId, targetFieldId: dateId, aggregation: "max" })).id;
    minDateFormulaId = (await createComputed("公式最早日期", "rollup", { relationFieldId: relationId, targetFieldId: dateFormulaId, aggregation: "min" })).id;

    targetAId = (await request(server()).post(`/api/tables/${targetTableId}/records`).set("Cookie", adminCookie).send({ data: {
      [targetPrimaryId]: "Alpha", [numberId]: 10, [currencyId]: 12.5, [dateId]: "2026-08-01", [checkboxId]: false, [selectId]: option.body.id,
    } }).expect(201)).body.id as string;
    targetBId = (await request(server()).post(`/api/tables/${targetTableId}/records`).set("Cookie", adminCookie).send({ data: {
      [targetPrimaryId]: "Beta", [numberId]: 20, [currencyId]: 17.5, [dateId]: "2026-08-09", [checkboxId]: true,
    } }).expect(201)).body.id as string;
    targetBlankId = (await request(server()).post(`/api/tables/${targetTableId}/records`).set("Cookie", adminCookie).send({ data: {
      [targetPrimaryId]: "Blank",
    } }).expect(201)).body.id as string;
    await request(server()).delete(`/api/field-options/${option.body.id as string}`).set("Cookie", adminCookie).expect(200);
    const sourceRecord = await request(server()).post(`/api/tables/${sourceTableId}/records`).set("Cookie", adminCookie).send({ data: {
      [sourcePrimaryId]: "Source One", [relationId]: [targetBId, targetAId], [singleRelationId]: targetAId,
    } }).expect(201);
    sourceRecordId = sourceRecord.body.id as string;
    sourceVersion = sourceRecord.body.version as number;
    blankSourceRecordId = (await request(server()).post(`/api/tables/${sourceTableId}/records`).set("Cookie", adminCookie).send({ data: {
      [sourcePrimaryId]: "Blank Source", [relationId]: [targetBlankId],
    } }).expect(201)).body.id as string;
    await prisma.tablePermission.create({ data: { userId, tableId: sourceTableId, permission: "view" } });
    userCookie = await login(normalUsername, normalPassword);
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it("creates strict readonly fields and rejects invalid flags, configs, and target types", async () => {
    const fields = await request(server()).get(`/api/tables/${sourceTableId}/fields`).set("Cookie", adminCookie).expect(200);
    expect(fields.body.find((field: { id: string }) => field.id === lookupTextId)).toMatchObject({
      readonly: true, required: false, uniqueValue: false,
      computedMeta: { kind: "lookup", accessible: true, resultType: "text", multiple: true },
    });
    for (const payload of [
      { name: "必填查找", fieldType: "lookup", required: true, config: { relationFieldId: relationId, targetFieldId: numberId } },
      { name: "可写汇总", fieldType: "rollup", readonly: false, config: { relationFieldId: relationId, aggregation: "count" } },
      { name: "唯一查找", fieldType: "lookup", uniqueValue: true, config: { relationFieldId: relationId, targetFieldId: numberId } },
    ]) await request(server()).post(`/api/tables/${sourceTableId}/fields`).set("Cookie", adminCookie).send(payload).expect(400);
    for (const targetFieldId of [multiId, targetRelationId, targetLookupId, targetRollupId]) {
      await request(server()).post(`/api/tables/${sourceTableId}/fields`).set("Cookie", adminCookie)
        .send({ name: `不支持 ${targetFieldId}`, fieldType: "lookup", config: { relationFieldId: relationId, targetFieldId } })
        .expect(400).expect((response) => expect(response.body.code).toBe("LOOKUP_TARGET_TYPE_NOT_SUPPORTED"));
    }
    await request(server()).post(`/api/tables/${sourceTableId}/fields`).set("Cookie", adminCookie)
      .send({ name: "错误求和", fieldType: "rollup", config: { relationFieldId: relationId, targetFieldId: dateId, aggregation: "sum" } })
      .expect(400).expect((response) => expect(response.body.code).toBe("ROLLUP_TARGET_TYPE_NOT_SUPPORTED"));
    await request(server()).patch(`/api/tables/${sourceTableId}/primary-field`).set("Cookie", adminCookie)
      .send({ fieldId: lookupTextId }).expect(400).expect((response) => expect(response.body.code).toBe("INVALID_PRIMARY_FIELD_TYPE"));
    await request(server()).patch(`/api/tables/${sourceTableId}/primary-field`).set("Cookie", adminCookie)
      .send({ fieldId: countId }).expect(400).expect((response) => expect(response.body.code).toBe("INVALID_PRIMARY_FIELD_TYPE"));
  });

  it("materializes ordered Lookup, Formula targets, and every Rollup without persistence", async () => {
    const response = await request(server()).get(`/api/records/${sourceRecordId}`).set("Cookie", adminCookie).expect(200);
    expect(response.body.data).toMatchObject({
      [lookupTextId]: ["Beta", "Alpha"],
      [lookupNumberId]: [20, 10],
      [lookupCurrencyId]: [17.5, 12.5],
      [lookupDateId]: ["2026-08-09", "2026-08-01"],
      [lookupCheckboxId]: [true, false],
      [lookupSelectId]: [null, "进行中"],
      [lookupSingleId]: "Alpha",
      [lookupFormulaId]: [40, 20],
      [lookupOnlyFormulaResultId]: [20, 10],
      [countId]: 2,
      [countNonEmptyId]: 2,
      [sumId]: 30,
      [sumCurrencyId]: 30,
      [sumFormulaId]: 60,
      [sumCurrencyFormulaId]: 60,
      [averageId]: 15,
      [averageNumberId]: 15,
      [minId]: "2026-08-01",
      [maxId]: 40,
      [minNumberId]: 10,
      [maxNumberId]: 20,
      [minCurrencyId]: 12.5,
      [maxCurrencyId]: 17.5,
      [maxDateId]: "2026-08-09",
      [minDateFormulaId]: "2026-08-01",
    });
    expect(response.body.data[lookupErrorId]).toBeNull();
    expect(response.body.computedErrors[lookupErrorId]).toMatchObject({ code: "COMPUTED_TARGET_FORMULA_ERROR" });
    expect(response.body.data[rollupErrorId]).toBeNull();
    expect(response.body.computedErrors[rollupErrorId]).toMatchObject({ code: "COMPUTED_TARGET_FORMULA_ERROR" });
    const stored = await prisma.record.findUniqueOrThrow({ where: { id: sourceRecordId } });
    for (const fieldId of [lookupTextId, lookupFormulaId, countId, sumId, averageId, minId, maxId]) {
      expect(stored.data).not.toHaveProperty(fieldId);
    }

    const blank = await request(server()).get(`/api/records/${blankSourceRecordId}`).set("Cookie", adminCookie).expect(200);
    expect(blank.body.data[lookupNumberId]).toEqual([null]);
    expect(blank.body.data[sumId]).toBe(0);
    expect(blank.body.data[sumCurrencyId]).toBe(0);
    expect(blank.body.data[sumFormulaId]).toBe(0);
    expect(blank.body.data[averageId]).toBeNull();
    expect(blank.body.data[minId]).toBeNull();
  });

  it("isolates computed runtime failures per Record and keeps list responses at HTTP 200", async () => {
    const response = await request(server()).get(`/api/tables/${sourceTableId}/records`).set("Cookie", adminCookie).expect(200);
    const failed = response.body.items.find((record: { id: string }) => record.id === sourceRecordId);
    const healthy = response.body.items.find((record: { id: string }) => record.id === blankSourceRecordId);
    expect(failed.computedErrors[lookupErrorId]).toMatchObject({ code: "COMPUTED_TARGET_FORMULA_ERROR" });
    expect(failed.computedErrors[rollupErrorId]).toMatchObject({ code: "COMPUTED_TARGET_FORMULA_ERROR" });
    expect(healthy.computedErrors).toBeUndefined();
    expect(healthy.data[sumId]).toBe(0);
  });

  it("redacts target metadata and values, including COUNT, until Target view is granted", async () => {
    const hiddenFields = await request(server()).get(`/api/tables/${sourceTableId}/fields`).set("Cookie", userCookie).expect(200);
    expect(hiddenFields.body.find((field: { id: string }) => field.id === lookupTextId)).toMatchObject({ config: {}, computedMeta: { kind: "lookup", accessible: false } });
    const hidden = await request(server()).get(`/api/records/${sourceRecordId}`).set("Cookie", userCookie).expect(200);
    expect(hidden.body.data[lookupTextId]).toBeNull();
    expect(hidden.body.data[countId]).toBeNull();
    expect(hidden.body.data[sumCurrencyId]).toBeNull();
    expect(hidden.body.computedAccess[lookupTextId]).toBe(false);
    expect(JSON.stringify(hidden.body)).not.toContain("Alpha");
    expect(JSON.stringify(hidden.body)).not.toContain(targetAId);

    await request(server()).put(`/api/users/${userId}/permissions`).set("Cookie", adminCookie)
      .send({ permissions: [{ tableId: sourceTableId, permission: "edit" }] }).expect(200);
    const ordinaryEdit = await request(server()).post(`/api/tables/${sourceTableId}/records`).set("Cookie", userCookie)
      .send({ data: { [sourcePrimaryId]: "ordinary edit without target access" } }).expect(201);
    expect(ordinaryEdit.body.data[lookupTextId]).toBeNull();
    expect(ordinaryEdit.body.data[countId]).toBeNull();
    expect(ordinaryEdit.body.computedAccess[lookupTextId]).toBe(false);

    await request(server()).put(`/api/users/${userId}/permissions`).set("Cookie", adminCookie).send({ permissions: [
      { tableId: sourceTableId, permission: "view" }, { tableId: targetTableId, permission: "view" },
    ] }).expect(200);
    const visible = await request(server()).get(`/api/records/${sourceRecordId}`).set("Cookie", userCookie).expect(200);
    expect(visible.body.data[lookupTextId]).toEqual(["Beta", "Alpha"]);
    expect(visible.body.data[countId]).toBe(2);
    expect(visible.body.data[lookupSelectId]).toEqual([null, "进行中"]);

    await request(server()).put(`/api/users/${userId}/permissions`).set("Cookie", adminCookie)
      .send({ permissions: [{ tableId: sourceTableId, permission: "view" }] }).expect(200);
    const revoked = await request(server()).get(`/api/records/${sourceRecordId}`).set("Cookie", userCookie).expect(200);
    expect(revoked.body.data[lookupTextId]).toBeNull();
    expect(revoked.body.data[countId]).toBeNull();
  });

  it("recomputes after target and relation mutations without extra Source versions", async () => {
    const beforeSourceVersion = (await prisma.record.findUniqueOrThrow({ where: { id: sourceRecordId } })).version;
    const targetA = await request(server()).get(`/api/records/${targetAId}`).set("Cookie", adminCookie).expect(200);
    await request(server()).patch(`/api/records/${targetAId}/cells/${numberId}`).set("Cookie", adminCookie)
      .send({ version: targetA.body.version, value: 30 }).expect(200);
    expect((await prisma.record.findUniqueOrThrow({ where: { id: sourceRecordId } })).version).toBe(beforeSourceVersion);
    const recalculated = await request(server()).get(`/api/records/${sourceRecordId}`).set("Cookie", adminCookie).expect(200);
    expect(recalculated.body.data[sumId]).toBe(50);
    expect(recalculated.body.data[lookupFormulaId]).toEqual([40, 60]);

    const changed = await request(server()).patch(`/api/records/${sourceRecordId}/cells/${relationId}`).set("Cookie", adminCookie)
      .send({ version: sourceVersion, value: [targetAId, targetBId] }).expect(200);
    sourceVersion = changed.body.version as number;
    expect(Number(sourceVersion)).toBe(Number(beforeSourceVersion) + 1);
    expect(changed.body.data[lookupTextId]).toEqual(["Alpha", "Beta"]);
    expect(changed.body.data[sumFormulaId]).toBe(100);
  });

  it("rejects every Record write path for computed fields", async () => {
    await request(server()).post(`/api/tables/${sourceTableId}/records`).set("Cookie", adminCookie)
      .send({ data: { [sourcePrimaryId]: "forbidden", [lookupTextId]: "leak" } }).expect(400)
      .expect((response) => expect(response.body.code).toBe("FIELD_TYPE_NOT_WRITABLE"));
    await request(server()).patch(`/api/records/${sourceRecordId}/cells/${lookupTextId}`).set("Cookie", adminCookie)
      .send({ version: sourceVersion, value: "leak" }).expect(400).expect((response) => expect(response.body.code).toBe("FIELD_TYPE_NOT_WRITABLE"));
    await request(server()).patch(`/api/records/${sourceRecordId}`).set("Cookie", adminCookie)
      .send({ version: sourceVersion, data: { [sumId]: 999 } }).expect(400).expect((response) => expect(response.body.code).toBe("FIELD_TYPE_NOT_WRITABLE"));
    await request(server()).post(`/api/tables/${sourceTableId}/records/batch-write`).set("Cookie", adminCookie)
      .send({ updates: [{ id: sourceRecordId, version: sourceVersion, data: { [countId]: 999 } }] }).expect(400)
      .expect((response) => expect(response.body.code).toBe("FIELD_TYPE_NOT_WRITABLE"));
  });

  it("keeps Relation history but excludes a deleted Target from current computed values", async () => {
    const targetB = await request(server()).get(`/api/records/${targetBId}`).set("Cookie", adminCookie).expect(200);
    const beforeSourceVersion = (await prisma.record.findUniqueOrThrow({ where: { id: sourceRecordId } })).version;
    await request(server()).delete(`/api/records/${targetBId}?version=${String(targetB.body.version)}`).set("Cookie", adminCookie).expect(200);
    const response = await request(server()).get(`/api/records/${sourceRecordId}`).set("Cookie", adminCookie).expect(200);
    expect(response.body.relationDisplay[relationId].values).toEqual(expect.arrayContaining([
      expect.objectContaining({ recordId: targetBId, isDeleted: true }),
    ]));
    expect(response.body.data[lookupTextId]).toEqual(["Alpha", null]);
    expect(response.body.data[countId]).toBe(1);
    expect(response.body.data[sumId]).toBe(30);
    expect(response.body.data[sumCurrencyId]).toBe(12.5);
    expect((await prisma.record.findUniqueOrThrow({ where: { id: sourceRecordId } })).version).toBe(beforeSourceVersion);
  });

  it("blocks cross-table dependencies and incompatible Formula result changes", async () => {
    await request(server()).delete(`/api/fields/${relationId}`).set("Cookie", adminCookie).expect(409)
      .expect((response) => expect(response.body.details.dependencies).toContain("computed_relation"));
    await request(server()).delete(`/api/fields/${numberId}`).set("Cookie", adminCookie).expect(409)
      .expect((response) => expect(response.body.details.dependencies).toContain("computed_target"));
    await request(server()).patch(`/api/fields/${formulaId}`).set("Cookie", adminCookie).send({
      config: { expression: `"text"`, resultType: "text" },
    }).expect(409).expect((response) => expect(response.body.code).toBe("COMPUTED_DEPENDENCY_INCOMPATIBLE"));
    await request(server()).patch(`/api/fields/${lookupOnlyFormulaId}`).set("Cookie", adminCookie).send({
      config: { expression: `"renamed"`, resultType: "text" },
    }).expect(200);
    const compatible = await request(server()).get(`/api/tables/${targetTableId}/fields`).set("Cookie", adminCookie).expect(200);
    expect(compatible.body.find((field: { id: string }) => field.id === lookupOnlyFormulaId).config.resultType).toBe("text");
    const compatibleLookup = await request(server()).get(`/api/records/${sourceRecordId}`).set("Cookie", adminCookie).expect(200);
    expect(compatibleLookup.body.data[lookupOnlyFormulaResultId]).toEqual(["renamed", null]);
    await request(server()).delete(`/api/fields/${lookupErrorId}`).set("Cookie", adminCookie).expect(200);
  });

  it("releases Relation and Target field guards after every dependent computed field is removed", async () => {
    const isolatedTarget = await createField(targetTableId, "可释放目标", "text");
    const isolatedRelation = await createField(sourceTableId, "可释放关联", "relation", {
      targetTableId,
      multiple: true,
    });
    const isolatedLookup = await createComputed("可释放查找", "lookup", {
      relationFieldId: isolatedRelation.id,
      targetFieldId: isolatedTarget.id,
    });
    const isolatedRollup = await createComputed("可释放计数", "rollup", {
      relationFieldId: isolatedRelation.id,
      aggregation: "count",
    });

    await request(server()).delete(`/api/fields/${isolatedRelation.id}`).set("Cookie", adminCookie).expect(409)
      .expect((response) => expect(response.body.details.dependencies).toContain("computed_relation"));
    await request(server()).delete(`/api/fields/${isolatedTarget.id}`).set("Cookie", adminCookie).expect(409)
      .expect((response) => expect(response.body.details.dependencies).toContain("computed_target"));
    await request(server()).delete(`/api/fields/${isolatedLookup.id}`).set("Cookie", adminCookie).expect(200);
    await request(server()).delete(`/api/fields/${isolatedTarget.id}`).set("Cookie", adminCookie).expect(200);
    await request(server()).delete(`/api/fields/${isolatedRelation.id}`).set("Cookie", adminCookie).expect(409);
    await request(server()).delete(`/api/fields/${isolatedRollup.id}`).set("Cookie", adminCookie).expect(200);
    await request(server()).delete(`/api/fields/${isolatedRelation.id}`).set("Cookie", adminCookie).expect(200);
  });
});
