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

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing Records integration environment: ${name}`);
  return value;
}

const databaseUrl = requiredEnvironment("DATABASE_URL");
const adminUsername = "admin";
const adminPassword = "admin";
const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
const userPassword = `Records-${randomUUID()}`;
const prisma = new PrismaClient({ adapter: new PrismaPg(databaseUrl) });

interface FieldIds {
  primary: string;
  other: string;
  long: string;
  number: string;
  currency: string;
  date: string;
  checkbox: string;
  single: string;
  multi: string;
  required: string;
  readonly: string;
  unique: string;
  deferred: string;
}

interface OptionIds {
  pending: string;
  progress: string;
  done: string;
  a: string;
  b: string;
}

function cookie(response: Response): string {
  const values = response.headers["set-cookie"];
  if (!Array.isArray(values) || !values[0]) throw new Error("Missing session cookie");
  return values[0].split(";", 1)[0]!;
}

function expectCode(code: string) {
  return (response: Response): void => {
    expect(response.body).toMatchObject({ code, details: expect.any(Object) });
  };
}

function json(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    typeof item === "bigint" ? item.toString() : item,
  );
}

describe("Records Record Engine integration", () => {
  let app: INestApplication;
  let adminId: string;
  let adminCookie: string;
  const userIds: Record<string, string> = {};
  const userCookies: Record<string, string> = {};
  let tableId: string;
  const fields = {} as FieldIds;
  const options = {} as OptionIds;

  const server = () => app.getHttpServer();

  async function createField(
    targetTableId: string,
    name: string,
    fieldType: string,
    extra: Record<string, unknown> = {},
  ): Promise<Response> {
    return request(server())
      .post(`/api/tables/${targetTableId}/fields`)
      .set("Cookie", adminCookie)
      .send({ name, fieldType, ...extra })
      .expect(201);
  }

  async function createRecord(
    data: Record<string, unknown>,
    session = adminCookie,
    targetTableId = tableId,
  ): Promise<Response> {
    return request(server())
      .post(`/api/tables/${targetTableId}/records`)
      .set("Cookie", session)
      .send({ data });
  }

  function requiredData(label = `required-${randomUUID()}`): Record<string, unknown> {
    return { [fields.required]: label };
  }

  beforeAll(async () => {
    await prisma.$connect();
    const admin = await prisma.user.findFirstOrThrow({
      where: { username: adminUsername, deletedAt: null },
    });
    adminId = admin.id;
    await prisma.user.update({
      where: { id: adminId },
      data: { mustChangePassword: false },
    });
    for (const permission of ["view", "edit", "manage", "none"] as const) {
      const user = await prisma.user.create({
        data: {
          username: `records_${permission}_${suffix}`,
          displayName: `Records ${permission}`,
          passwordHash: await hashPassword(userPassword),
          mustChangePassword: false,
        },
      });
      userIds[permission] = user.id;
    }

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();

    adminCookie = cookie(
      await request(server())
        .post("/api/auth/login")
        .send({ username: adminUsername, password: adminPassword })
        .expect(200),
    );
    for (const permission of ["view", "edit", "manage", "none"] as const) {
      userCookies[permission] = cookie(
        await request(server())
          .post("/api/auth/login")
          .send({ username: `records_${permission}_${suffix}`, password: userPassword })
          .expect(200),
      );
    }

    const table = await request(server())
      .post("/api/tables")
      .set("Cookie", adminCookie)
      .send({ name: `Records Records ${suffix}` })
      .expect(201);
    tableId = table.body.id as string;
    fields.primary = table.body.primaryFieldId as string;
    const other = await request(server())
      .post("/api/tables")
      .set("Cookie", adminCookie)
      .send({ name: `Records Other ${suffix}` })
      .expect(201);
    fields.other = other.body.primaryFieldId as string;

    for (const permission of ["view", "edit", "manage"] as const) {
      await prisma.tablePermission.create({
        data: { userId: userIds[permission]!, tableId, permission },
      });
    }

    fields.long = (await createField(tableId, "长文本", "long_text")).body.id as string;
    fields.number = (
      await createField(tableId, "数量", "number", { config: { precision: 2 } })
    ).body.id as string;
    fields.currency = (
      await createField(tableId, "金额测试", "currency", {
        config: { currency: "CNY", precision: 2 },
      })
    ).body.id as string;
    fields.date = (
      await createField(tableId, "日期测试", "date", {
        config: { includeTime: false, format: "YYYY-MM-DD" },
      })
    ).body.id as string;
    fields.checkbox = (await createField(tableId, "启用", "checkbox")).body.id as string;
    fields.single = (await createField(tableId, "状态", "single_select")).body.id as string;
    fields.multi = (await createField(tableId, "标签", "multi_select")).body.id as string;
    fields.required = (
      await createField(tableId, "必填标识", "text", { required: true })
    ).body.id as string;
    fields.readonly = (
      await createField(tableId, "只读值", "text", { readonly: true })
    ).body.id as string;
    fields.unique = (
      await createField(tableId, "唯一编号", "text", { uniqueValue: true })
    ).body.id as string;

    for (const [key, label, position] of [
      ["pending", "待处理", 0],
      ["progress", "处理中", 1],
      ["done", "已完成", 2],
    ] as const) {
      const option = await prisma.fieldOption.create({
        data: { fieldId: fields.single!, label, position },
      });
      options[key] = option.id;
    }
    for (const [key, label, position] of [
      ["a", "标签 A", 0],
      ["b", "标签 B", 1],
    ] as const) {
      const option = await prisma.fieldOption.create({
        data: { fieldId: fields.multi!, label, position },
      });
      options[key] = option.id;
    }
    fields.deferred = (
      await prisma.dataField.create({
        data: {
          tableId,
          name: "未来计算",
          fieldType: "lookup",
          position: 99,
          config: {},
        },
      })
    ).id;
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it("enforces authentication and view/edit/manage permission mapping", async () => {
    await request(server()).get(`/api/tables/${tableId}/records`).expect(401);
    await request(server())
      .get(`/api/tables/${tableId}/records`)
      .set("Cookie", userCookies.view!)
      .expect(200);
    await request(server())
      .get(`/api/tables/${tableId}/records`)
      .set("Cookie", userCookies.none!)
      .expect(403)
      .expect(expectCode("FORBIDDEN"));
    await createRecord(requiredData(), userCookies.view!).then((response) => {
      expect(response.status).toBe(403);
      expect(response.body.code).toBe("FORBIDDEN");
    });
    await createRecord(requiredData("edit"), userCookies.edit!).then((response) => {
      expect(response.status).toBe(201);
    });
    await createRecord(requiredData("manage"), userCookies.manage!).then((response) => {
      expect(response.status).toBe(201);
    });
    await createRecord(requiredData("admin"), adminCookie).then((response) => {
      expect(response.status).toBe(201);
    });
  });

  it("creates normalized UUID-keyed JSONB values and safe audit snapshots", async () => {
    const response = await createRecord({
      ...requiredData("all-types"),
      [fields.primary]: "  name with spaces  ",
      [fields.long]: "long\nvalue",
      [fields.number]: 12.34,
      [fields.currency]: -9.99,
      [fields.date]: "2026-08-08",
      [fields.checkbox]: false,
      [fields.single]: options.pending,
      [fields.multi]: [options.b, options.a],
    }).then((result) => {
      expect(result.status).toBe(201);
      return result;
    });
    expect(response.body).toMatchObject({
      tableId,
      version: 1,
      createdBy: adminId,
      updatedBy: adminId,
      data: {
        [fields.primary]: "  name with spaces  ",
        [fields.number]: 12.34,
        [fields.checkbox]: false,
        [fields.multi]: [options.a, options.b],
      },
    });
    expect(Object.keys(response.body.data)).not.toContain("名称");
    const stored = await prisma.record.findUniqueOrThrow({ where: { id: response.body.id } });
    expect(stored.version).toBe(1n);
    const responseOrdinaryData = { ...response.body.data } as Record<string, unknown>;
    expect(responseOrdinaryData[fields.deferred]).toBeNull();
    delete responseOrdinaryData[fields.deferred];
    expect(stored.data).toEqual(responseOrdinaryData);
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { recordId: response.body.id, metadata: { path: ["eventType"], equals: "RECORD_CREATED" } },
    });
    expect(audit.afterData).toBeTruthy();
    expect(json(audit)).not.toContain("SESSION_SECRET");
    expect((audit.metadata as Record<string, unknown>).recordDisplay).toBe("  name with spaces  ");
  });

  it("normalizes blank values to missing keys", async () => {
    const response = await createRecord({
      ...requiredData("blank"),
      [fields.primary]: "   ",
      [fields.number]: null,
      [fields.date]: "",
      [fields.single]: null,
      [fields.multi]: [],
      [fields.checkbox]: false,
    });
    expect(response.status).toBe(201);
    for (const fieldId of [fields.primary, fields.number, fields.date, fields.single, fields.multi]) {
      expect(response.body.data).not.toHaveProperty(fieldId!);
    }
    expect(response.body.data[fields.checkbox!]).toBe(false);
  });

  it("rejects unknown, cross-table, deleted, readonly, required, invalid, and deferred writes", async () => {
    const deleted = await createField(tableId, "已删除字段", "text");
    await prisma.dataField.update({ where: { id: deleted.body.id }, data: { deletedAt: new Date() } });
    const malformedPayload = JSON.stringify({
      data: JSON.parse(
        `{"${fields.required}":"malformed","__proto__":"x"}`,
      ),
    });
    await request(server())
      .post(`/api/tables/${tableId}/records`)
      .set("Cookie", adminCookie)
      .set("Content-Type", "application/json")
      .send(malformedPayload)
      .expect(404)
      .expect(expectCode("FIELD_NOT_FOUND"));
    const cases: Array<[Record<string, unknown>, number, string]> = [
      [{ ...requiredData(), [randomUUID()]: "x" }, 404, "FIELD_NOT_FOUND"],
      [{ ...requiredData(), [fields.other]: "x" }, 400, "FIELD_NOT_IN_TABLE"],
      [{ ...requiredData(), [deleted.body.id as string]: "x" }, 404, "FIELD_NOT_FOUND"],
      [{ ...requiredData(), [fields.readonly]: "x" }, 400, "READONLY_FIELD_WRITE"],
      [{ [fields.primary]: "missing required" }, 400, "REQUIRED_FIELD_MISSING"],
      [{ ...requiredData(), [fields.number]: 1.234 }, 400, "FIELD_VALIDATION_ERROR"],
      [{ ...requiredData(), [fields.checkbox]: "true" }, 400, "FIELD_VALIDATION_ERROR"],
      [{ ...requiredData(), [fields.single]: randomUUID() }, 400, "FIELD_OPTION_NOT_FOUND"],
      [{ ...requiredData(), [fields.multi]: [options.a, options.a] }, 400, "FIELD_VALIDATION_ERROR"],
      [{ ...requiredData(), [fields.deferred]: "x" }, 400, "FIELD_TYPE_NOT_WRITABLE"],
    ];
    for (const [data, status, code] of cases) {
      await createRecord(data).then((response) => {
        expect(response.status).toBe(status);
        expect(response.body.code).toBe(code);
      });
    }
  });

  it("rolls back Record creation when its Audit write fails", async () => {
    await prisma.$executeRaw`
      CREATE FUNCTION records_reject_record_audit() RETURNS trigger AS $$
      BEGIN
        IF NEW.metadata->>'eventType' = 'RECORD_CREATED'
           AND NEW.after_data::text LIKE '%atomic-failure%' THEN
          RAISE EXCEPTION 'records audit failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `;
    await prisma.$executeRaw`
      CREATE TRIGGER records_reject_record_audit_trigger
      BEFORE INSERT ON audit_logs
      FOR EACH ROW EXECUTE FUNCTION records_reject_record_audit()
    `;
    try {
      await createRecord(requiredData("atomic-failure")).then((response) => {
        expect(response.status).toBe(500);
      });
      expect(
        await prisma.record.count({
          where: { data: { path: [fields.required!], equals: "atomic-failure" } },
        }),
      ).toBe(0);
    } finally {
      await prisma.$executeRaw`DROP TRIGGER IF EXISTS records_reject_record_audit_trigger ON audit_logs`;
      await prisma.$executeRaw`DROP FUNCTION IF EXISTS records_reject_record_audit()`;
    }
  });

  it("merges multi-field PATCH atomically and preserves omitted values", async () => {
    const created = await createRecord({
      ...requiredData("patch"),
      [fields.primary]: "before",
      [fields.number]: 1.25,
      [fields.long]: "keep",
    });
    const id = created.body.id as string;
    const updated = await request(server())
      .patch(`/api/records/${id}`)
      .set("Cookie", userCookies.edit!)
      .send({
        version: 1,
        data: { [fields.primary]: "after", [fields.number]: null },
      })
      .expect(200);
    expect(updated.body).toMatchObject({ version: 2, data: { [fields.primary]: "after", [fields.long]: "keep" } });
    expect(updated.body.data).not.toHaveProperty(fields.number!);

    const beforeFailure = await prisma.record.findUniqueOrThrow({ where: { id } });
    await request(server())
      .patch(`/api/records/${id}`)
      .set("Cookie", userCookies.edit!)
      .send({ version: 2, data: { [fields.primary]: "must-rollback", [fields.number]: 1.234 } })
      .expect(400)
      .expect(expectCode("FIELD_VALIDATION_ERROR"));
    expect((await prisma.record.findUniqueOrThrow({ where: { id } })).data).toEqual(beforeFailure.data);

    await request(server())
      .patch(`/api/records/${id}`)
      .set("Cookie", userCookies.edit!)
      .send({ version: 2, data: { [fields.required]: null } })
      .expect(400)
      .expect(expectCode("REQUIRED_FIELD_MISSING"));
    await request(server())
      .patch(`/api/records/${id}`)
      .set("Cookie", userCookies.edit!)
      .send({ version: 2, data: { [fields.readonly]: "blocked" } })
      .expect(400)
      .expect(expectCode("READONLY_FIELD_WRITE"));
  });

  it("updates one cell, increments version, and records fieldId Audit metadata", async () => {
    const created = await createRecord({ ...requiredData("cell"), [fields.number]: 10 });
    const response = await request(server())
      .patch(`/api/records/${created.body.id}/cells/${fields.number}`)
      .set("Cookie", userCookies.edit!)
      .send({ version: 1, value: 20 })
      .expect(200);
    expect(response.body).toMatchObject({ version: 2, data: { [fields.number]: 20 } });
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: {
        recordId: created.body.id,
        metadata: { path: ["eventType"], equals: "RECORD_CELL_UPDATED" },
      },
    });
    expect(audit.metadata).toMatchObject({ fieldId: fields.number });
  });

  it("uses a conditional write so real concurrent updates yield one success and one 409", async () => {
    const created = await createRecord({ ...requiredData("version"), [fields.primary]: "base" });
    const send = (value: string) =>
      request(server())
        .patch(`/api/records/${created.body.id}/cells/${fields.primary}`)
        .set("Cookie", userCookies.edit!)
        .send({ version: 1, value });
    const responses = await Promise.all([send("client-a"), send("client-b")]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(responses.find((response) => response.status === 409)?.body.code).toBe(
      "RECORD_VERSION_CONFLICT",
    );
    const stored = await prisma.record.findUniqueOrThrow({ where: { id: created.body.id } });
    expect(stored.version).toBe(2n);
    expect(["client-a", "client-b"]).toContain((stored.data as Record<string, unknown>)[fields.primary!]);
  });

  it("serializes concurrent unique creates and updates with advisory locks", async () => {
    const createSame = (marker: string) =>
      createRecord({ ...requiredData(marker), [fields.unique]: "same-create" });
    const creates = await Promise.all([createSame("unique-a"), createSame("unique-b")]);
    expect(creates.map((response) => response.status).sort()).toEqual([201, 409]);
    expect(creates.find((response) => response.status === 409)?.body.code).toBe(
      "UNIQUE_FIELD_CONFLICT",
    );
    expect(
      await prisma.record.count({
        where: {
          tableId,
          deletedAt: null,
          data: { path: [fields.unique!], equals: "same-create" },
        },
      }),
    ).toBe(1);

    const left = await createRecord({ ...requiredData("left"), [fields.unique]: "left" });
    const right = await createRecord({ ...requiredData("right"), [fields.unique]: "right" });
    const updates = await Promise.all(
      [left, right].map((record) =>
        request(server())
          .patch(`/api/records/${record.body.id}`)
          .set("Cookie", userCookies.edit!)
          .send({ version: 1, data: { [fields.unique]: "same-update" } }),
      ),
    );
    expect(updates.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(
      await prisma.record.count({
        where: {
          tableId,
          deletedAt: null,
          data: { path: [fields.unique!], equals: "same-update" },
        },
      }),
    ).toBe(1);

    const conflictTarget = await createRecord({
      ...requiredData("unique-rollback"),
      [fields.primary]: "unchanged",
      [fields.unique]: "rollback-source",
    });
    await request(server())
      .patch(`/api/records/${conflictTarget.body.id}`)
      .set("Cookie", userCookies.edit!)
      .send({
        version: 1,
        data: { [fields.primary]: "must-not-persist", [fields.unique]: "same-create" },
      })
      .expect(409)
      .expect(expectCode("UNIQUE_FIELD_CONFLICT"));
    expect(
      ((await prisma.record.findUniqueOrThrow({
        where: { id: conflictTarget.body.id },
      })).data as Record<string, unknown>)[fields.primary],
    ).toBe("unchanged");
  });

  it("preserves deleted Field and Option history while sanitizing active DTOs", async () => {
    const historicalField = await createField(tableId, "历史字段", "text");
    const created = await createRecord({
      ...requiredData("history"),
      [historicalField.body.id as string]: "historical-value",
      [fields.single]: options.done,
    });
    await prisma.dataField.update({
      where: { id: historicalField.body.id },
      data: { deletedAt: new Date() },
    });
    await prisma.fieldOption.update({ where: { id: options.done }, data: { deletedAt: new Date() } });
    const patched = await request(server())
      .patch(`/api/records/${created.body.id}`)
      .set("Cookie", userCookies.edit!)
      .send({ version: 1, data: { [fields.primary]: "history-updated" } })
      .expect(200);
    expect(patched.body.data).not.toHaveProperty(historicalField.body.id as string);
    expect(patched.body.data[fields.single!]).toBe(options.done);
    const raw = (await prisma.record.findUniqueOrThrow({ where: { id: created.body.id } })).data as Record<string, unknown>;
    expect(raw[historicalField.body.id as string]).toBe("historical-value");
    expect(raw[fields.single!]).toBe(options.done);
    await request(server())
      .patch(`/api/records/${created.body.id}/cells/${fields.single}`)
      .set("Cookie", userCookies.edit!)
      .send({ version: 2, value: options.done })
      .expect(200);
    await createRecord({ ...requiredData("new-deleted-option"), [fields.single]: options.done })
      .then((response) => {
        expect(response.status).toBe(400);
        expect(response.body.code).toBe("FIELD_OPTION_NOT_FOUND");
      });
  });

  it("paginates stable table-scoped reads and hides deleted Records", async () => {
    const first = await createRecord(requiredData("page-1"));
    await createRecord(requiredData("page-2"));
    const page = await request(server())
      .get(`/api/tables/${tableId}/records?limit=1&offset=0`)
      .set("Cookie", userCookies.view!)
      .expect(200);
    expect(page.body.items).toHaveLength(1);
    expect(page.body.total).toBeGreaterThan(1);
    expect(page.body).toMatchObject({ limit: 1, offset: 0 });
    await request(server())
      .get(`/api/tables/${tableId}/records?limit=201`)
      .set("Cookie", userCookies.view!)
      .expect(400);

    await request(server())
      .delete(`/api/records/${first.body.id}?version=1`)
      .set("Cookie", userCookies.manage!)
      .expect(200);
    await request(server())
      .get(`/api/records/${first.body.id}`)
      .set("Cookie", userCookies.view!)
      .expect(404)
      .expect(expectCode("RECORD_NOT_FOUND"));
  });

  it("requires manage for delete, checks versions, and releases soft-deleted unique values", async () => {
    const created = await createRecord({ ...requiredData("delete"), [fields.unique]: "reusable" });
    for (const session of [userCookies.view!, userCookies.edit!]) {
      await request(server())
        .delete(`/api/records/${created.body.id}?version=1`)
        .set("Cookie", session)
        .expect(403);
    }
    await request(server())
      .delete(`/api/records/${created.body.id}`)
      .set("Cookie", userCookies.manage!)
      .expect(400);
    await request(server())
      .delete(`/api/records/${created.body.id}?version=2`)
      .set("Cookie", userCookies.manage!)
      .expect(409)
      .expect(expectCode("RECORD_VERSION_CONFLICT"));
    await request(server())
      .delete(`/api/records/${created.body.id}?version=1`)
      .set("Cookie", userCookies.manage!)
      .expect(200);
    const stored = await prisma.record.findUniqueOrThrow({ where: { id: created.body.id } });
    expect(stored.deletedAt).not.toBeNull();
    expect(stored.version).toBe(2n);
    expect((stored.data as Record<string, unknown>)[fields.unique!]).toBe("reusable");
    expect((await createRecord({ ...requiredData("reuse"), [fields.unique]: "reusable" })).status).toBe(201);
  });

  it("rolls back a whole versioned batch and writes per-Record Audit on success", async () => {
    const left = await createRecord(requiredData("batch-left"));
    const right = await createRecord(requiredData("batch-right"));
    await request(server())
      .post(`/api/tables/${tableId}/records/batch-delete`)
      .set("Cookie", userCookies.edit!)
      .send({ records: [{ id: left.body.id, version: 1 }] })
      .expect(403);
    await request(server())
      .post(`/api/tables/${tableId}/records/batch-delete`)
      .set("Cookie", userCookies.manage!)
      .send({ records: [{ id: left.body.id, version: 1 }, { id: left.body.id, version: 1 }] })
      .expect(400)
      .expect(expectCode("INVALID_BATCH_REQUEST"));
    await request(server())
      .post(`/api/tables/${tableId}/records/batch-delete`)
      .set("Cookie", userCookies.manage!)
      .send({ records: [{ id: randomUUID(), version: 1 }] })
      .expect(400)
      .expect(expectCode("INVALID_BATCH_REQUEST"));
    await request(server())
      .post(`/api/tables/${tableId}/records/batch-delete`)
      .set("Cookie", userCookies.manage!)
      .send({ records: [{ id: left.body.id, version: 1 }, { id: right.body.id, version: 2 }] })
      .expect(409)
      .expect(expectCode("RECORD_VERSION_CONFLICT"));
    expect(await prisma.record.count({ where: { id: { in: [left.body.id, right.body.id] }, deletedAt: null } })).toBe(2);

    await request(server())
      .post(`/api/tables/${tableId}/records/batch-delete`)
      .set("Cookie", userCookies.manage!)
      .send({ records: [{ id: left.body.id, version: 1 }, { id: right.body.id, version: 1 }] })
      .expect(200)
      .expect((response: Response) => {
        expect(response.body).toEqual({ success: true, deletedCount: 2 });
      });
    expect(await prisma.record.count({ where: { id: { in: [left.body.id, right.body.id] }, deletedAt: null } })).toBe(0);
    expect(
      await prisma.auditLog.count({
        where: {
          recordId: { in: [left.body.id, right.body.id] },
          metadata: { path: ["batch"], equals: true },
        },
      }),
    ).toBe(2);
  });

  it("atomically batch-writes updates and creates with edit permission and per-record Audit", async () => {
    const left = await createRecord({ ...requiredData("grid-left"), [fields.number]: 1 });
    const right = await createRecord({ ...requiredData("grid-right"), [fields.number]: 2 });
    await request(server())
      .post(`/api/tables/${tableId}/records/batch-write`)
      .send({ updates: [{ id: left.body.id, version: 1, data: { [fields.number]: 10 } }] })
      .expect(401);
    await request(server())
      .post(`/api/tables/${tableId}/records/batch-write`)
      .set("Cookie", userCookies.view!)
      .send({ updates: [{ id: left.body.id, version: 1, data: { [fields.number]: 10 } }] })
      .expect(403);

    const response = await request(server())
      .post(`/api/tables/${tableId}/records/batch-write`)
      .set("Cookie", userCookies.edit!)
      .send({
        updates: [
          { id: right.body.id, version: 1, data: { [fields.number]: 20 } },
          { id: left.body.id, version: 1, data: { [fields.number]: 10 } },
        ],
        creates: [
          {
            clientId: "grid-new",
            data: { ...requiredData("grid-created"), [fields.number]: 30 },
          },
        ],
      })
      .expect(200);
    expect(response.body.updated).toHaveLength(2);
    expect(response.body.updated.map((record: { version: number }) => record.version)).toEqual([
      2,
      2,
    ]);
    expect(response.body.created).toMatchObject([
      { clientId: "grid-new", record: { version: 1, data: { [fields.number]: 30 } } },
    ]);
    const affectedIds = [
      left.body.id as string,
      right.body.id as string,
      response.body.created[0].record.id as string,
    ];
    expect(
      await prisma.auditLog.count({
        where: {
          recordId: { in: affectedIds },
          metadata: { path: ["source"], equals: "grid_paste" },
        },
      }),
    ).toBe(3);
  });

  it("rolls back every batch-write row for stale, invalid, readonly, required, option, and unique failures", async () => {
    const left = await createRecord({
      ...requiredData("rollback-left"),
      [fields.number]: 1,
      [fields.unique]: `batch-unique-${suffix}`,
    });
    const right = await createRecord({ ...requiredData("rollback-right"), [fields.number]: 2 });
    const baseline = await prisma.record.findMany({
      where: { id: { in: [left.body.id, right.body.id] } },
      orderBy: { id: "asc" },
    });
    const cases: Array<[Record<string, unknown>, number, string]> = [
      [
        {
          updates: [
            { id: left.body.id, version: 1, data: { [fields.number]: 10 } },
            { id: right.body.id, version: 2, data: { [fields.number]: 20 } },
          ],
        },
        409,
        "RECORD_VERSION_CONFLICT",
      ],
      [
        {
          updates: [
            { id: left.body.id, version: 1, data: { [fields.number]: 10 } },
            { id: right.body.id, version: 1, data: { [fields.number]: 1.234 } },
          ],
        },
        400,
        "FIELD_VALIDATION_ERROR",
      ],
      [
        { creates: [{ clientId: "readonly", data: { ...requiredData(), [fields.readonly]: "x" } }] },
        400,
        "READONLY_FIELD_WRITE",
      ],
      [
        { creates: [{ clientId: "required", data: { [fields.number]: 1 } }] },
        400,
        "REQUIRED_FIELD_MISSING",
      ],
      [
        {
          creates: [
            { clientId: "option", data: { ...requiredData(), [fields.single]: randomUUID() } },
          ],
        },
        400,
        "FIELD_OPTION_NOT_FOUND",
      ],
      [
        {
          updates: [{ id: right.body.id, version: 1, data: { [fields.number]: 20 } }],
          creates: [
            {
              clientId: "unique",
              data: { ...requiredData(), [fields.unique]: `batch-unique-${suffix}` },
            },
          ],
        },
        409,
        "UNIQUE_FIELD_CONFLICT",
      ],
    ];
    for (const [payload, status, code] of cases) {
      await request(server())
        .post(`/api/tables/${tableId}/records/batch-write`)
        .set("Cookie", userCookies.edit!)
        .send(payload)
        .expect(status)
        .expect(expectCode(code));
      const current = await prisma.record.findMany({
        where: { id: { in: [left.body.id, right.body.id] } },
        orderBy: { id: "asc" },
      });
      expect(current.map((record) => [record.version, record.data])).toEqual(
        baseline.map((record) => [record.version, record.data]),
      );
    }
  });

  it("validates batch-write shape, table ownership, row and cell limits", async () => {
    const created = await createRecord(requiredData("batch-shape"));
    await request(server())
      .post(`/api/tables/${tableId}/records/batch-write`)
      .set("Cookie", userCookies.edit!)
      .send({})
      .expect(400)
      .expect(expectCode("INVALID_BATCH_WRITE_REQUEST"));
    await request(server())
      .post(`/api/tables/${tableId}/records/batch-write`)
      .set("Cookie", userCookies.edit!)
      .send({
        updates: [
          { id: created.body.id, version: 1, data: { [fields.number]: 1 } },
          { id: created.body.id, version: 1, data: { [fields.number]: 2 } },
        ],
      })
      .expect(400)
      .expect(expectCode("INVALID_BATCH_WRITE_REQUEST"));
    const otherRecord = await createRecord({}, adminCookie, (await prisma.dataTable.findFirstOrThrow({
      where: { name: `Records Other ${suffix}` },
    })).id);
    await request(server())
      .post(`/api/tables/${tableId}/records/batch-write`)
      .set("Cookie", userCookies.edit!)
      .send({ updates: [{ id: otherRecord.body.id, version: 1, data: {} }] })
      .expect(400)
      .expect(expectCode("INVALID_BATCH_WRITE_REQUEST"));
    const tooManyRows = Array.from({ length: 500 }, (_, index) => ({
      clientId: `row-${index}`,
      data: requiredData(`limit-${index}`),
    }));
    await request(server())
      .post(`/api/tables/${tableId}/records/batch-write`)
      .set("Cookie", userCookies.edit!)
      .send({
        updates: [{ id: created.body.id, version: 1, data: {} }],
        creates: tooManyRows,
      })
      .expect(400)
      .expect(expectCode("BATCH_WRITE_LIMIT_EXCEEDED"));
    const elevenCells = Object.fromEntries(
      [
        fields.primary,
        fields.long,
        fields.number,
        fields.currency,
        fields.date,
        fields.checkbox,
        fields.single,
        fields.multi,
        fields.required,
        fields.readonly,
        fields.unique,
      ].map((fieldId) => [fieldId, null]),
    );
    await request(server())
      .post(`/api/tables/${tableId}/records/batch-write`)
      .set("Cookie", userCookies.edit!)
      .send({
        creates: Array.from({ length: 500 }, (_, index) => ({
          clientId: `cells-${index}`,
          data: elevenCells,
        })),
      })
      .expect(400)
      .expect(expectCode("BATCH_WRITE_LIMIT_EXCEEDED"));
  });

  it("protects concurrent batch writes with one successful version update", async () => {
    const created = await createRecord({ ...requiredData("batch-race"), [fields.number]: 1 });
    const send = (value: number) =>
      request(server())
        .post(`/api/tables/${tableId}/records/batch-write`)
        .set("Cookie", userCookies.edit!)
        .send({
          updates: [{ id: created.body.id, version: 1, data: { [fields.number]: value } }],
        });
    const responses = await Promise.all([send(10), send(20)]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(responses.find((response) => response.status === 409)?.body.code).toBe(
      "RECORD_VERSION_CONFLICT",
    );
  });

  it("searches active field values and active or deleted option labels server-side", async () => {
    const historicalField = await createField(tableId, `搜索后删除 ${suffix}`, "text");
    const oldOption = await prisma.fieldOption.create({
      data: { fieldId: fields.single, label: `历史状态 ${suffix}`, position: 99 },
    });
    const searchable = await createRecord({
      ...requiredData(`Search Mixed ${suffix}`),
      [fields.long]: `Long Content ${suffix}`,
      [fields.number]: 712.25,
      [fields.currency]: 88.5,
      [fields.date]: "2026-08-08",
      [fields.single]: oldOption.id,
      [fields.multi]: [options.a],
      [historicalField.body.id as string]: `hidden-marker-${suffix}`,
    });
    await prisma.dataField.update({
      where: { id: historicalField.body.id },
      data: { deletedAt: new Date() },
    });
    await prisma.fieldOption.update({ where: { id: oldOption.id }, data: { deletedAt: new Date() } });

    for (const term of [
      `search mixed ${suffix}`,
      `long content ${suffix}`,
      "712.25",
      "88.5",
      "2026-08-08",
      `历史状态 ${suffix}`,
      "标签 A",
    ]) {
      const response = await request(server())
        .get(`/api/tables/${tableId}/records`)
        .query({ search: term, limit: 200, offset: 0 })
        .set("Cookie", userCookies.view!)
        .expect(200);
      expect(response.body.total).toBeGreaterThanOrEqual(1);
      expect(response.body.items.map((item: { id: string }) => item.id)).toContain(
        searchable.body.id,
      );
    }
    await request(server())
      .get(`/api/tables/${tableId}/records`)
      .query({ search: `hidden-marker-${suffix}` })
      .set("Cookie", userCookies.view!)
      .expect(200)
      .expect((response: Response) => expect(response.body.items).toHaveLength(0));
    await request(server())
      .get(`/api/tables/${tableId}/records`)
      .query({ search: "' OR 1=1 --" })
      .set("Cookie", userCookies.view!)
      .expect(200)
      .expect((response: Response) => expect(response.body.items).toHaveLength(0));
    await request(server())
      .get(`/api/tables/${tableId}/records`)
      .query({ search: "x".repeat(201) })
      .set("Cookie", userCookies.view!)
      .expect(400);
    await request(server())
      .get(`/api/tables/${tableId}/fields?includeDeletedOptions=true`)
      .set("Cookie", userCookies.view!)
      .expect(200)
      .expect((response: Response) => {
        const field = response.body.find((item: { id: string }) => item.id === fields.single);
        expect(field.options).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: oldOption.id, isDeleted: true, deletedAt: expect.any(String) }),
          ]),
        );
      });
    await request(server())
      .get(`/api/tables/${tableId}/fields`)
      .set("Cookie", userCookies.view!)
      .expect(200)
      .expect((response: Response) => {
        const field = response.body.find((item: { id: string }) => item.id === fields.single);
        expect(field.options.some((option: { id: string }) => option.id === oldOption.id)).toBe(false);
      });
  });

  it("protects field metadata from incompatible existing Record data", async () => {
    const table = await request(server())
      .post("/api/tables")
      .set("Cookie", adminCookie)
      .send({ name: `Records Compatibility ${suffix}` })
      .expect(201);
    const compatTableId = table.body.id as string;
    const required = await createField(compatTableId, "可必填", "text");
    const completeRequired = await createField(compatTableId, "完整必填", "text");
    const duplicate = await createField(compatTableId, "可唯一重复", "text");
    const cleanUnique = await createField(compatTableId, "可唯一", "text");
    const number = await createField(compatTableId, "精度", "number", { config: { precision: 2 } });
    const currency = await createField(compatTableId, "金额", "currency", {
      config: { currency: "CNY", precision: 2 },
    });
    const date = await createField(compatTableId, "时间", "date", {
      config: { includeTime: true, format: "YYYY-MM-DD" },
    });
    for (const [index, unique] of ["u1", "u2"].entries()) {
      await createRecord(
        {
          [required.body.id as string]: index === 0 ? "present" : null,
          [completeRequired.body.id as string]: `present-${index}`,
          [duplicate.body.id as string]: "duplicate",
          [cleanUnique.body.id as string]: unique,
          [number.body.id as string]: 1.25,
          [currency.body.id as string]: 9.99,
          [date.body.id as string]: "2026-08-08T12:30:00.000Z",
        },
        adminCookie,
        compatTableId,
      ).then((response) => expect(response.status).toBe(201));
    }

    await request(server())
      .patch(`/api/fields/${required.body.id}`)
      .set("Cookie", adminCookie)
      .send({ required: true })
      .expect(409)
      .expect(expectCode("FIELD_CONSTRAINT_CONFLICT"));
    expect((await prisma.dataField.findUniqueOrThrow({ where: { id: required.body.id } })).required).toBe(false);
    await request(server())
      .patch(`/api/fields/${completeRequired.body.id}`)
      .set("Cookie", adminCookie)
      .send({ required: true })
      .expect(200);
    await request(server())
      .patch(`/api/fields/${duplicate.body.id}`)
      .set("Cookie", adminCookie)
      .send({ uniqueValue: true })
      .expect(409);
    await request(server())
      .patch(`/api/fields/${cleanUnique.body.id}`)
      .set("Cookie", adminCookie)
      .send({ uniqueValue: true })
      .expect(200);
    await request(server())
      .patch(`/api/fields/${number.body.id}`)
      .set("Cookie", adminCookie)
      .send({ config: { precision: 0 } })
      .expect(409);
    await request(server())
      .patch(`/api/fields/${number.body.id}`)
      .set("Cookie", adminCookie)
      .send({ config: { precision: 3 } })
      .expect(200);
    await request(server())
      .patch(`/api/fields/${currency.body.id}`)
      .set("Cookie", adminCookie)
      .send({ config: { currency: "CNY", precision: 1 } })
      .expect(409);
    await request(server())
      .patch(`/api/fields/${date.body.id}`)
      .set("Cookie", adminCookie)
      .send({ config: { includeTime: false, format: "YYYY-MM-DD" } })
      .expect(409);
    await request(server())
      .patch(`/api/fields/${required.body.id}`)
      .set("Cookie", adminCookie)
      .send({ readonly: true })
      .expect(200);
  });

  it("denies Record access after table soft delete", async () => {
    const table = await request(server())
      .post("/api/tables")
      .set("Cookie", adminCookie)
      .send({ name: `Records Deleted Table ${suffix}` })
      .expect(201);
    const record = await createRecord({}, adminCookie, table.body.id as string);
    expect(record.status).toBe(201);
    await request(server())
      .delete(`/api/tables/${table.body.id}`)
      .set("Cookie", adminCookie)
      .expect(200);
    await request(server())
      .get(`/api/records/${record.body.id}`)
      .set("Cookie", adminCookie)
      .expect(404)
      .expect(expectCode("TABLE_NOT_FOUND"));
  });
});
