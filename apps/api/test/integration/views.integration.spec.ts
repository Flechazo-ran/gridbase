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
  if (!value) throw new Error(`Missing Views integration environment: ${name}`);
  return value;
}

const databaseUrl = required("DATABASE_URL");
const adminUsername = "admin";
const adminPassword = "admin";
const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
const userPassword = `Views-${randomUUID()}`;
const prisma = new PrismaClient({ adapter: new PrismaPg(databaseUrl) });

function cookie(response: Response): string {
  const values = response.headers["set-cookie"];
  if (!Array.isArray(values) || !values[0]) throw new Error("Missing session cookie");
  return values[0].split(";", 1)[0]!;
}

describe("Views Views, Query, and Layout integration", () => {
  let app: INestApplication;
  let adminCookie: string;
  const cookies: Record<string, string> = {};
  const userIds: Record<string, string> = {};
  let tableId: string;
  let targetTableId: string;
  let nameFieldId: string;
  let amountFieldId: string;
  let longTextFieldId: string;
  let currencyFieldId: string;
  let dateFieldId: string;
  let checkboxFieldId: string;
  let multiFieldId: string;
  let statusFieldId: string;
  let relationFieldId: string;
  let pendingOptionId: string;
  let doneOptionId: string;
  let redTagOptionId: string;
  let blueTagOptionId: string;
  let targetRecordId: string;
  let viewId: string;

  const server = () => app.getHttpServer();

  function session(kind: string): string {
    const value = cookies[kind];
    if (!value) throw new Error(`Missing session ${kind}`);
    return value;
  }

  async function login(username: string, password: string): Promise<string> {
    return cookie(await request(server()).post("/api/auth/login").send({ username, password }).expect(200));
  }

  async function createUser(kind: string, status: "view" | "edit" | "manage" | "none"): Promise<void> {
    const user = await prisma.user.create({
      data: {
        username: `views_${kind}_${suffix}`,
        displayName: `Views ${kind}`,
        passwordHash: await hashPassword(userPassword),
        mustChangePassword: false,
      },
    });
    userIds[kind] = user.id;
    if (status !== "none") await prisma.tablePermission.create({ data: { userId: user.id, tableId, permission: status } });
    if (kind === "view") {
      await prisma.tablePermission.create({
        data: { userId: user.id, tableId: targetTableId, permission: "view" },
      });
    }
  }

  async function queryNames(
    body: Record<string, unknown>,
    authCookie = adminCookie,
  ): Promise<string[]> {
    const response = await request(server())
      .post(`/api/tables/${tableId}/records/query`)
      .set("Cookie", authCookie)
      .send(body)
      .expect(200);
    return response.body.items.map(
      (item: { data: Record<string, unknown> }) => item.data[nameFieldId] as string,
    );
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

    const table = await request(server()).post("/api/tables").set("Cookie", adminCookie).send({ name: `Views Query ${suffix}` }).expect(201);
    tableId = table.body.id as string;
    nameFieldId = table.body.primaryFieldId as string;
    const target = await request(server()).post("/api/tables").set("Cookie", adminCookie).send({ name: `Views Target ${suffix}` }).expect(201);
    targetTableId = target.body.id as string;
    const targetRecord = await request(server()).post(`/api/tables/${targetTableId}/records`).set("Cookie", adminCookie).send({ data: { [target.body.primaryFieldId]: "Alpha" } }).expect(201);
    targetRecordId = targetRecord.body.id as string;
    const amount = await request(server()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie).send({ name: "数量", fieldType: "number" }).expect(201);
    amountFieldId = amount.body.id as string;
    const longText = await request(server()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie).send({ name: "备注", fieldType: "long_text" }).expect(201);
    longTextFieldId = longText.body.id as string;
    const currency = await request(server()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie).send({ name: "金额测试", fieldType: "currency" }).expect(201);
    currencyFieldId = currency.body.id as string;
    const date = await request(server()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie).send({ name: "日期", fieldType: "date" }).expect(201);
    dateFieldId = date.body.id as string;
    const checkbox = await request(server()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie).send({ name: "启用", fieldType: "checkbox" }).expect(201);
    checkboxFieldId = checkbox.body.id as string;
    const multi = await request(server()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie).send({ name: "标签", fieldType: "multi_select" }).expect(201);
    multiFieldId = multi.body.id as string;
    redTagOptionId = (await prisma.fieldOption.create({ data: { fieldId: multiFieldId, label: "红色", position: 0 } })).id;
    blueTagOptionId = (await prisma.fieldOption.create({ data: { fieldId: multiFieldId, label: "蓝色", position: 1 } })).id;
    const status = await request(server()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie).send({ name: "状态", fieldType: "single_select" }).expect(201);
    statusFieldId = status.body.id as string;
    pendingOptionId = (await prisma.fieldOption.create({ data: { fieldId: statusFieldId, label: "待处理", position: 0 } })).id;
    doneOptionId = (await prisma.fieldOption.create({ data: { fieldId: statusFieldId, label: "已完成", position: 1 } })).id;
    const relation = await request(server()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie).send({ name: "关联", fieldType: "relation", config: { targetTableId, multiple: false } }).expect(201);
    relationFieldId = relation.body.id as string;
    for (const item of [
      { name: "Alpha", note: "Red Apple", amount: 30, currency: 300.5, date: "2026-08-03", enabled: true, tags: [redTagOptionId, blueTagOptionId], status: pendingOptionId, relation: targetRecordId },
      { name: "beta", note: "Blue Berry", amount: 10, currency: 100.25, date: "2026-08-01", enabled: false, tags: [blueTagOptionId], status: doneOptionId, relation: undefined },
      { name: "Gamma", note: undefined, amount: 20, currency: 200, date: "2026-08-02", enabled: true, tags: undefined, status: pendingOptionId, relation: undefined },
    ]) {
      await request(server()).post(`/api/tables/${tableId}/records`).set("Cookie", adminCookie).send({ data: {
        [nameFieldId]: item.name,
        [amountFieldId]: item.amount,
        [currencyFieldId]: item.currency,
        [dateFieldId]: item.date,
        [checkboxFieldId]: item.enabled,
        [statusFieldId]: item.status,
        ...(item.note ? { [longTextFieldId]: item.note } : {}),
        ...(item.tags ? { [multiFieldId]: item.tags } : {}),
        ...(item.relation ? { [relationFieldId]: item.relation } : {}),
      } }).expect(201);
    }
    await createUser("view", "view");
    await createUser("edit", "edit");
    await createUser("manage", "manage");
    await createUser("none", "none");
    cookies.view = await login(`views_view_${suffix}`, userPassword);
    cookies.edit = await login(`views_edit_${suffix}`, userPassword);
    cookies.manage = await login(`views_manage_${suffix}`, userPassword);
    cookies.none = await login(`views_none_${suffix}`, userPassword);
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it("creates an atomic default View and never duplicates Records", async () => {
    const response = await request(server()).get(`/api/tables/${tableId}/views`).set("Cookie", adminCookie).expect(200);
    expect(response.body).toHaveLength(1);
    expect(response.body[0]).toMatchObject({ name: "全部记录", type: "grid", position: 0, config: { filterConjunction: "all", hiddenFieldIds: [], fieldOrder: [], frozenFieldIds: [] }, filters: [], sorts: [], groups: [] });
    expect(await prisma.record.count({ where: { tableId, deletedAt: null } })).toBe(3);
  });

  it("enforces public View permissions", async () => {
    await request(server()).get(`/api/tables/${tableId}/views`).expect(401);
    await request(server()).get(`/api/tables/${tableId}/views`).set("Cookie", session("view")).expect(200);
    await request(server()).get(`/api/tables/${tableId}/views`).set("Cookie", session("edit")).expect(200);
    await request(server()).get(`/api/tables/${tableId}/views`).set("Cookie", session("none")).expect(403);
    await request(server()).post(`/api/tables/${tableId}/records/query`).set("Cookie", session("view")).send({ filters: [] }).expect(200);
    await request(server()).post(`/api/tables/${tableId}/records/query`).set("Cookie", session("edit")).send({ filters: [] }).expect(200);
    await request(server()).post(`/api/tables/${tableId}/records/query`).set("Cookie", session("none")).send({ filters: [] }).expect(403);
    await request(server()).post(`/api/tables/${tableId}/views`).set("Cookie", session("view")).send({ name: "禁止" }).expect(403);
    await request(server()).post(`/api/tables/${tableId}/views`).set("Cookie", session("edit")).send({ name: "禁止" }).expect(403);
    const created = await request(server()).post(`/api/tables/${tableId}/views`).set("Cookie", session("manage")).send({ name: `管理视图 ${suffix}` }).expect(201);
    viewId = created.body.id as string;
    await request(server()).get(`/api/views/${viewId}`).set("Cookie", session("view")).expect(200);
    await request(server()).patch(`/api/views/${viewId}`).set("Cookie", session("view")).send({ name: "禁止" }).expect(403);
    await request(server()).patch(`/api/views/${viewId}`).set("Cookie", session("edit")).send({ name: "禁止" }).expect(403);
    await request(server()).delete(`/api/views/${viewId}`).set("Cookie", session("view")).expect(403);
  });

  it("lets a view user save, load, and reset a private page-scoped View", async () => {
    const definition = {
      config: {
        filterConjunction: "all",
        hiddenFieldIds: [longTextFieldId],
        fieldOrder: [nameFieldId, amountFieldId, currencyFieldId],
        columnWidths: { [nameFieldId]: 240, [amountFieldId]: 160 },
        frozenFieldIds: [nameFieldId],
        searchMode: "highlight",
        fillRules: [{ id: "amount-alert", fieldId: amountFieldId, operator: "greater_than", value: 20, color: "red" }],
        groupAggregations: { [amountFieldId]: "sum", [currencyFieldId]: "none" },
      },
      filters: [{ fieldId: statusFieldId, operator: "is", value: pendingOptionId }],
      sorts: [{ fieldId: amountFieldId, direction: "desc" }],
      groups: [{ fieldId: statusFieldId, direction: "asc" }],
    };
    const saved = await request(server()).put(`/api/tables/${tableId}/personal-view`)
      .set("Cookie", session("view")).send(definition).expect(200);
    expect(saved.body).toMatchObject({
      tableId,
      userId: userIds.view,
      config: definition.config,
      filters: definition.filters,
      sorts: definition.sorts,
      groups: definition.groups,
    });
    const loaded = await request(server()).get(`/api/tables/${tableId}/personal-view`)
      .set("Cookie", session("view")).expect(200);
    expect(loaded.body).toMatchObject(saved.body);
    await request(server()).get(`/api/tables/${tableId}/personal-view`)
      .set("Cookie", session("edit")).expect(200).expect((response) => expect(response.text).toBe(""));
    expect(await prisma.personalView.count({ where: { tableId } })).toBe(1);

    const recordCount = await prisma.record.count({ where: { tableId, deletedAt: null } });
    await request(server()).delete(`/api/tables/${tableId}/personal-view`)
      .set("Cookie", session("view")).expect(200).expect({ success: true });
    await request(server()).get(`/api/tables/${tableId}/personal-view`)
      .set("Cookie", session("view")).expect(200).expect((response) => expect(response.text).toBe(""));
    expect(await prisma.record.count({ where: { tableId, deletedAt: null } })).toBe(recordCount);
  });

  it("enforces case-insensitive names, full reorder, soft-delete reuse, and rollback", async () => {
    const first = await request(server()).post(`/api/tables/${tableId}/views`).set("Cookie", adminCookie).send({ name: "Case View" }).expect(201);
    await request(server()).post(`/api/tables/${tableId}/views`).set("Cookie", adminCookie).send({ name: "case view" }).expect(409).expect((response) => {
      expect(response.body.code).toBe("VIEW_NAME_ALREADY_EXISTS");
    });
    const before = await request(server()).get(`/api/tables/${tableId}/views`).set("Cookie", session("manage")).expect(200);
    const reversed = before.body.map((view: { id: string }) => view.id).reverse();
    const reordered = await request(server()).patch(`/api/tables/${tableId}/views/reorder`).set("Cookie", session("manage")).send({ viewIds: reversed }).expect(200);
    expect(reordered.body.map((view: { id: string }) => view.id)).toEqual(reversed);
    await request(server()).patch(`/api/tables/${tableId}/views/reorder`).set("Cookie", session("manage")).send({ viewIds: [reversed[0], reversed[0]] }).expect(400);
    const afterInvalid = await request(server()).get(`/api/tables/${tableId}/views`).set("Cookie", session("manage")).expect(200);
    expect(afterInvalid.body.map((view: { id: string }) => view.id)).toEqual(reversed);
    await request(server()).delete(`/api/views/${first.body.id}`).set("Cookie", adminCookie).expect(200);
    await request(server()).post(`/api/tables/${tableId}/views`).set("Cookie", adminCookie).send({ name: "case view" }).expect(201);
  });

  it("runs server-side filters, AND/OR, sort, group, search, and pagination", async () => {
    const filtered = await request(server()).post(`/api/tables/${tableId}/records/query`).set("Cookie", adminCookie).send({ filters: [{ fieldId: statusFieldId, operator: "is", value: pendingOptionId }], sorts: [{ fieldId: amountFieldId, direction: "desc" }], limit: 200, offset: 0 }).expect(200);
    expect(filtered.body.total).toBe(2);
    expect(filtered.body.items.map((item: { data: Record<string, unknown> }) => item.data[amountFieldId])).toEqual([30, 20]);
    const any = await request(server()).post(`/api/tables/${tableId}/records/query`).set("Cookie", adminCookie).send({ filterConjunction: "any", filters: [{ fieldId: statusFieldId, operator: "is", value: pendingOptionId }, { fieldId: amountFieldId, operator: "equals", value: 10 }] }).expect(200);
    expect(any.body.total).toBe(3);
    const searched = await request(server()).post(`/api/tables/${tableId}/records/query`).set("Cookie", adminCookie).send({ search: "B" }).expect(200);
    expect(searched.body.total).toBe(1);
    const grouped = await request(server()).post(`/api/tables/${tableId}/records/query`).set("Cookie", adminCookie).send({ groups: [{ fieldId: statusFieldId, direction: "asc" }], sorts: [{ fieldId: amountFieldId, direction: "desc" }] }).expect(200);
    expect(grouped.body.items).toHaveLength(3);
  });

  it("keeps empty semantics, strict dates, unsupported types, and injection inputs safe", async () => {
    const emptyMulti = await request(server()).post(`/api/tables/${tableId}/records/query`).set("Cookie", adminCookie).send({ filters: [{ fieldId: multiFieldId, operator: "is_empty" }] }).expect(200);
    expect(emptyMulti.body.total).toBe(1);
    const emptyRelation = await request(server()).post(`/api/tables/${tableId}/records/query`).set("Cookie", adminCookie).send({ filters: [{ fieldId: relationFieldId, operator: "is_empty" }] }).expect(200);
    expect(emptyRelation.body.total).toBe(2);
    await request(server()).post(`/api/tables/${tableId}/records/query`).set("Cookie", adminCookie).send({ filters: [{ fieldId: dateFieldId, operator: "equals", value: "2026-02-30" }] }).expect(400).expect((response) => expect(response.body.code).toBe("INVALID_FILTER"));
    await request(server()).post(`/api/tables/${tableId}/records/query`).set("Cookie", adminCookie).send({ sorts: [{ fieldId: relationFieldId, direction: "asc" }] }).expect(400).expect((response) => expect(response.body.code).toBe("SORT_FIELD_TYPE_NOT_SUPPORTED"));
    const injection = await request(server()).post(`/api/tables/${tableId}/records/query`).set("Cookie", adminCookie).send({ search: "' OR 1=1 --", filters: [{ fieldId: nameFieldId, operator: "contains", value: "%' OR TRUE --" }] }).expect(200);
    expect(injection.body.total).toBe(0);
    expect(await prisma.dataTable.count({ where: { id: tableId } })).toBe(1);
  });

  it("applies the complete supported Filter operator matrix with typed PostgreSQL semantics", async () => {
    const cases: Array<{ label: string; filter: Record<string, unknown>; expected: string[] }> = [
      { label: "text equals", filter: { fieldId: nameFieldId, operator: "equals", value: "ALPHA" }, expected: ["Alpha"] },
      { label: "text contains", filter: { fieldId: nameFieldId, operator: "contains", value: "amm" }, expected: ["Gamma"] },
      { label: "text not contains", filter: { fieldId: nameFieldId, operator: "not_contains", value: "amm" }, expected: ["Alpha", "beta"] },
      { label: "long text equals", filter: { fieldId: longTextFieldId, operator: "equals", value: "red apple" }, expected: ["Alpha"] },
      { label: "long text contains", filter: { fieldId: longTextFieldId, operator: "contains", value: "BERRY" }, expected: ["beta"] },
      { label: "long text empty", filter: { fieldId: longTextFieldId, operator: "is_empty" }, expected: ["Gamma"] },
      { label: "number equals", filter: { fieldId: amountFieldId, operator: "equals", value: 20 }, expected: ["Gamma"] },
      { label: "number not equals", filter: { fieldId: amountFieldId, operator: "not_equals", value: 20 }, expected: ["Alpha", "beta"] },
      { label: "number greater", filter: { fieldId: amountFieldId, operator: "greater_than", value: 20 }, expected: ["Alpha"] },
      { label: "number greater or equal", filter: { fieldId: amountFieldId, operator: "greater_than_or_equal", value: 20 }, expected: ["Alpha", "Gamma"] },
      { label: "number less", filter: { fieldId: amountFieldId, operator: "less_than", value: 20 }, expected: ["beta"] },
      { label: "number less or equal", filter: { fieldId: amountFieldId, operator: "less_than_or_equal", value: 20 }, expected: ["beta", "Gamma"] },
      { label: "currency", filter: { fieldId: currencyFieldId, operator: "greater_than", value: 150 }, expected: ["Alpha", "Gamma"] },
      { label: "date before", filter: { fieldId: dateFieldId, operator: "before", value: "2026-08-02" }, expected: ["beta"] },
      { label: "date after", filter: { fieldId: dateFieldId, operator: "after", value: "2026-08-02" }, expected: ["Alpha"] },
      { label: "date on or before", filter: { fieldId: dateFieldId, operator: "on_or_before", value: "2026-08-02" }, expected: ["beta", "Gamma"] },
      { label: "date on or after", filter: { fieldId: dateFieldId, operator: "on_or_after", value: "2026-08-02" }, expected: ["Alpha", "Gamma"] },
      { label: "checkbox true", filter: { fieldId: checkboxFieldId, operator: "is_true" }, expected: ["Alpha", "Gamma"] },
      { label: "checkbox false", filter: { fieldId: checkboxFieldId, operator: "is_false" }, expected: ["beta"] },
      { label: "single select", filter: { fieldId: statusFieldId, operator: "is", value: doneOptionId }, expected: ["beta"] },
      { label: "single select not", filter: { fieldId: statusFieldId, operator: "is_not", value: doneOptionId }, expected: ["Alpha", "Gamma"] },
      { label: "multi any", filter: { fieldId: multiFieldId, operator: "contains_any", value: [redTagOptionId] }, expected: ["Alpha"] },
      { label: "multi all", filter: { fieldId: multiFieldId, operator: "contains_all", value: [redTagOptionId, blueTagOptionId] }, expected: ["Alpha"] },
      { label: "multi none", filter: { fieldId: multiFieldId, operator: "contains_none", value: [redTagOptionId] }, expected: ["beta", "Gamma"] },
      { label: "relation any", filter: { fieldId: relationFieldId, operator: "contains_any", value: [targetRecordId] }, expected: ["Alpha"] },
      { label: "relation all", filter: { fieldId: relationFieldId, operator: "contains_all", value: [targetRecordId] }, expected: ["Alpha"] },
      { label: "relation none", filter: { fieldId: relationFieldId, operator: "contains_none", value: [targetRecordId] }, expected: ["beta", "Gamma"] },
      { label: "relation nonempty", filter: { fieldId: relationFieldId, operator: "is_not_empty" }, expected: ["Alpha"] },
    ];
    for (const testCase of cases) {
      expect(await queryNames({ filters: [testCase.filter] }))
        .toEqual(testCase.expected);
    }
    expect(await queryNames({
      search: "a",
      filterConjunction: "all",
      filters: [
        { fieldId: statusFieldId, operator: "is", value: pendingOptionId },
        { fieldId: amountFieldId, operator: "greater_than", value: 25 },
      ],
    })).toEqual(["Alpha"]);
    expect(await queryNames({
      filterConjunction: "any",
      filters: [
        { fieldId: statusFieldId, operator: "is", value: doneOptionId },
        { fieldId: amountFieldId, operator: "greater_than", value: 25 },
      ],
    })).toEqual(["Alpha", "beta"]);
  });

  it("sorts and groups supported types with blank-last stable pagination", async () => {
    await request(server()).post(`/api/tables/${tableId}/records`).set("Cookie", adminCookie).send({
      data: { [nameFieldId]: "Delta" },
    }).expect(201);
    const sortCases: Array<{ label: string; body: Record<string, unknown>; expected: string[] }> = [
      { label: "text asc", body: { sorts: [{ fieldId: nameFieldId, direction: "asc" }] }, expected: ["Alpha", "beta", "Delta", "Gamma"] },
      { label: "text desc", body: { sorts: [{ fieldId: nameFieldId, direction: "desc" }] }, expected: ["Gamma", "Delta", "beta", "Alpha"] },
      { label: "long text", body: { sorts: [{ fieldId: longTextFieldId, direction: "asc" }] }, expected: ["beta", "Alpha", "Gamma", "Delta"] },
      { label: "number asc", body: { sorts: [{ fieldId: amountFieldId, direction: "asc" }] }, expected: ["beta", "Gamma", "Alpha", "Delta"] },
      { label: "number desc", body: { sorts: [{ fieldId: amountFieldId, direction: "desc" }] }, expected: ["Alpha", "Gamma", "beta", "Delta"] },
      { label: "currency", body: { sorts: [{ fieldId: currencyFieldId, direction: "asc" }] }, expected: ["beta", "Gamma", "Alpha", "Delta"] },
      { label: "date", body: { sorts: [{ fieldId: dateFieldId, direction: "asc" }] }, expected: ["beta", "Gamma", "Alpha", "Delta"] },
      { label: "checkbox", body: { sorts: [{ fieldId: checkboxFieldId, direction: "asc" }] }, expected: ["beta", "Alpha", "Gamma", "Delta"] },
      { label: "single select position", body: { sorts: [{ fieldId: statusFieldId, direction: "asc" }] }, expected: ["Alpha", "Gamma", "beta", "Delta"] },
      { label: "multi sort precedence", body: { sorts: [{ fieldId: statusFieldId, direction: "asc" }, { fieldId: amountFieldId, direction: "desc" }] }, expected: ["Alpha", "Gamma", "beta", "Delta"] },
      { label: "group and sort", body: { groups: [{ fieldId: statusFieldId, direction: "asc" }], sorts: [{ fieldId: amountFieldId, direction: "desc" }] }, expected: ["Alpha", "Gamma", "beta", "Delta"] },
      { label: "multi-level group", body: { groups: [{ fieldId: statusFieldId, direction: "asc" }, { fieldId: checkboxFieldId, direction: "desc" }], sorts: [{ fieldId: amountFieldId, direction: "desc" }] }, expected: ["Alpha", "Gamma", "beta", "Delta"] },
      { label: "relation group", body: { groups: [{ fieldId: relationFieldId, direction: "asc" }] }, expected: ["Alpha", "beta", "Gamma", "Delta"] },
    ];
    for (const testCase of sortCases) {
      expect(await queryNames(testCase.body)).toEqual(testCase.expected);
    }
    expect(await queryNames({ sorts: [{ fieldId: amountFieldId, direction: "asc" }], limit: 2, offset: 1 }))
      .toEqual(["Gamma", "Alpha"]);
    for (const body of [
      { sorts: [{ fieldId: multiFieldId, direction: "asc" }] },
      { sorts: [{ fieldId: relationFieldId, direction: "asc" }] },
      { groups: [{ fieldId: longTextFieldId, direction: "asc" }] },
      { groups: [{ fieldId: multiFieldId, direction: "asc" }] },
    ]) {
      await request(server()).post(`/api/tables/${tableId}/records/query`).set("Cookie", adminCookie).send(body).expect(400);
    }
    await request(server()).post(`/api/tables/${tableId}/records/query`).set("Cookie", adminCookie).send({
      sorts: [{ fieldId: amountFieldId, direction: "asc" }, { fieldId: amountFieldId, direction: "desc" }],
    }).expect(400).expect((response) => expect(response.body.code).toBe("INVALID_QUERY_CONFIGURATION"));
    await request(server()).post(`/api/tables/${tableId}/records/query`).set("Cookie", adminCookie).send({
      sorts: [{ fieldId: amountFieldId, direction: "asc" }],
      groups: [{ fieldId: amountFieldId, direction: "asc" }],
    }).expect(400).expect((response) => expect(response.body.code).toBe("INVALID_QUERY_CONFIGURATION"));
    await request(server()).post(`/api/tables/${tableId}/records/query`).set("Cookie", adminCookie).send({
      groups: [
        { fieldId: statusFieldId, direction: "asc" },
        { fieldId: checkboxFieldId, direction: "asc" },
        { fieldId: nameFieldId, direction: "asc" },
      ],
    }).expect(400).expect((response) => expect(response.body.code).toBe("INVALID_QUERY_CONFIGURATION"));
  });

  it("keeps deleted Option and Relation targets queryable as historical values", async () => {
    await prisma.fieldOption.update({ where: { id: pendingOptionId }, data: { deletedAt: new Date() } });
    await prisma.record.update({ where: { id: targetRecordId }, data: { deletedAt: new Date() } });
    expect(await queryNames({ filters: [{ fieldId: statusFieldId, operator: "is", value: pendingOptionId }] }))
      .toEqual(["Alpha", "Gamma"]);
    expect(await queryNames({ filters: [{ fieldId: relationFieldId, operator: "contains_any", value: [targetRecordId] }] }))
      .toEqual(["Alpha"]);
    await request(server())
      .get(`/api/fields/${relationFieldId}/relation-options`)
      .query({ includeRecordIds: targetRecordId })
      .set("Cookie", adminCookie)
      .expect(200)
      .expect((response) => expect(response.body.selectedItems).toEqual([
        expect.objectContaining({
          recordId: targetRecordId,
          label: "Alpha",
          isDeleted: true,
        }),
      ]));
  });

  it("replaces a View definition transactionally and validates layout", async () => {
    await request(server()).patch(`/api/views/${viewId}`).set("Cookie", session("manage")).send({ name: "已保存", config: { filterConjunction: "all", hiddenFieldIds: [nameFieldId], fieldOrder: [statusFieldId], columnWidths: { [statusFieldId]: 220 }, frozenFieldIds: [statusFieldId] }, filters: [{ fieldId: amountFieldId, operator: "greater_than", value: 15 }], sorts: [{ fieldId: amountFieldId, direction: "desc" }], groups: [] }).expect(200);
    const saved = await request(server()).get(`/api/views/${viewId}`).set("Cookie", session("view")).expect(200);
    expect(saved.body).toMatchObject({ name: "已保存", config: { hiddenFieldIds: [nameFieldId], columnWidths: { [statusFieldId]: 220 } } });
    await request(server()).delete(`/api/fields/${amountFieldId}`).set("Cookie", adminCookie).expect(409).expect((response) => {
      expect(response.body).toMatchObject({ code: "FIELD_IN_USE", details: { dependencies: ["view_filter", "view_sort"] } });
      expect(response.body.details.viewIds).toContain(viewId);
    });
    await request(server()).patch(`/api/views/${viewId}`).set("Cookie", session("manage")).send({ name: "should rollback", config: { unknown: true }, filters: [], sorts: [], groups: [] }).expect(400);
    expect((await request(server()).get(`/api/views/${viewId}`).set("Cookie", session("manage"))).body.name).toBe("已保存");
    const layoutOnly = await request(server()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie).send({ name: "布局字段", fieldType: "text" }).expect(201);
    const layoutFieldId = layoutOnly.body.id as string;
    await request(server()).patch(`/api/views/${viewId}`).set("Cookie", session("manage")).send({ config: { filterConjunction: "all", hiddenFieldIds: [], fieldOrder: [layoutFieldId], columnWidths: { [layoutFieldId]: 200 }, frozenFieldIds: [layoutFieldId] }, filters: [], sorts: [], groups: [] }).expect(200);
    await request(server()).delete(`/api/fields/${layoutFieldId}`).set("Cookie", adminCookie).expect(200);
    const pruned = await request(server()).get(`/api/views/${viewId}`).set("Cookie", session("manage")).expect(200);
    expect(pruned.body.config).toMatchObject({ hiddenFieldIds: [], fieldOrder: [], columnWidths: {}, frozenFieldIds: [] });
  });

  it("blocks relation filter execution when the target permission is removed", async () => {
    const relationView = await request(server()).post(`/api/tables/${tableId}/views`).set("Cookie", adminCookie).send({ name: `关联筛选 ${suffix}`, filters: [{ fieldId: relationFieldId, operator: "contains_any", value: [targetRecordId] }] }).expect(201);
    const permittedViews = await request(server()).get(`/api/tables/${tableId}/views`).set("Cookie", session("view")).expect(200);
    const permittedView = permittedViews.body.find((view: { id: string }) => view.id === relationView.body.id);
    expect(permittedView.filters[0].value).toEqual([targetRecordId]);
    const executableFilters = permittedView.filters.map((filter: { fieldId: string; operator: string; value?: unknown }) => ({
      fieldId: filter.fieldId,
      operator: filter.operator,
      ...(filter.value === undefined ? {} : { value: filter.value }),
    }));
    await request(server()).post(`/api/tables/${tableId}/records/query`).set("Cookie", session("view")).send({ filters: executableFilters }).expect(200).expect((response) => {
      expect(response.body.total).toBe(1);
    });
    await prisma.tablePermission.deleteMany({ where: { userId: userIds.view, tableId: targetTableId } });
    const redactedViews = await request(server()).get(`/api/tables/${tableId}/views`).set("Cookie", session("view")).expect(200);
    const redactedView = redactedViews.body.find((view: { id: string }) => view.id === relationView.body.id);
    expect(redactedView.filters[0].value).toBeUndefined();
    expect(JSON.stringify(redactedViews.body)).not.toContain(targetRecordId);
    expect(JSON.stringify(redactedViews.body)).not.toContain("Alpha");
    await request(server()).get(`/api/views/${relationView.body.id}`).set("Cookie", session("view")).expect(200).expect((response) => {
      expect(JSON.stringify(response.body)).not.toContain(targetRecordId);
    });
    for (const filters of [
      redactedView.filters.map((filter: { fieldId: string; operator: string }) => ({
        fieldId: filter.fieldId,
        operator: filter.operator,
      })),
      [{ fieldId: relationFieldId, operator: "contains_any", value: [targetRecordId] }],
      [{ fieldId: relationFieldId, operator: "is_empty" }],
    ]) {
      await request(server()).post(`/api/tables/${tableId}/records/query`).set("Cookie", session("view")).send({ filters }).expect(403).expect((response) => {
        expect(response.body.code).toBe("RELATION_TARGET_FORBIDDEN");
        expect(JSON.stringify(response.body)).not.toContain(targetRecordId);
        expect(JSON.stringify(response.body)).not.toContain("Alpha");
      });
    }
  });

  it("protects the last View and soft deletes prior Views", async () => {
    await request(server()).delete(`/api/views/${viewId}`).set("Cookie", session("manage")).expect(200);
    const remaining = await request(server()).get(`/api/tables/${tableId}/views`).set("Cookie", adminCookie).expect(200);
    expect(remaining.body.length).toBeGreaterThan(0);
    for (const view of remaining.body.slice(1)) await request(server()).delete(`/api/views/${view.id}`).set("Cookie", adminCookie).expect(200);
    await request(server()).delete(`/api/views/${remaining.body[0].id}`).set("Cookie", adminCookie).expect(409);
  });

  it("writes structured Audit events for persisted View changes", async () => {
    const logs = await prisma.auditLog.findMany({
      where: { tableId },
      select: { metadata: true },
    });
    const eventTypes = logs.flatMap((log) => {
      const metadata = log.metadata as Record<string, unknown>;
      return typeof metadata.eventType === "string" ? [metadata.eventType] : [];
    });
    expect(eventTypes).toEqual(expect.arrayContaining([
      "VIEW_CREATED",
      "VIEW_UPDATED",
      "VIEW_DELETED",
      "VIEWS_REORDERED",
    ]));
    expect(JSON.stringify(logs)).not.toMatch(/password|secret/i);
  });
});
