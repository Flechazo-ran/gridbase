import { randomUUID } from "node:crypto";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaPg } from "@prisma/adapter-pg";
import request, { type Response } from "supertest";

import { AppModule } from "../../src/app.module";
import { configureApp } from "../../src/app.setup";
import { PrismaClient } from "../../src/generated/prisma/client";
import { hashPassword } from "../../src/modules/auth/auth.crypto";
import { PermissionService } from "../../src/modules/permissions/permissions.service";

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing Tables and fields integration environment: ${name}`);
  return value;
}

const databaseUrl = requiredEnvironment("DATABASE_URL");
const adminUsername = "admin";
const adminPassword = "admin";
const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
const normalUsername = `tables_fields_normal_${suffix}`;
const normalPassword = `Normal-${randomUUID()}`;

const prisma = new PrismaClient({ adapter: new PrismaPg(databaseUrl) });

function getCookie(response: Response): string {
  const cookies = response.headers["set-cookie"];
  if (!Array.isArray(cookies) || typeof cookies[0] !== "string") {
    throw new Error("Expected a Set-Cookie header");
  }
  const pair = cookies[0].split(";", 1)[0];
  if (!pair) throw new Error("Expected a cookie pair");
  return pair;
}

function expectCode(code: string) {
  return (response: Response): void => {
    expect(response.body).toMatchObject({ code, details: expect.any(Object) });
  };
}

function safeJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    typeof item === "bigint" ? item.toString() : item,
  );
}

describe("Tables and fields dynamic table and basic field metadata integration", () => {
  let app: INestApplication;
  let permissionService: PermissionService;
  let adminId: string;
  let normalId: string;
  let adminCookie: string;
  let normalCookie: string;
  let tableAId: string;
  let tableBId: string;
  let tableCId: string;
  let tableDId: string;
  let tableDName: string;
  let tableASlug: string;
  let tableDSlug: string;
  let permissionTableId: string;
  let defaultFieldAId: string;
  const fields: Record<string, string> = {};
  const options: Record<string, string> = {};

  const server = () => app.getHttpServer();

  async function createTable(name: string, description?: string): Promise<Response> {
    return request(server())
      .post("/api/tables")
      .set("Cookie", adminCookie)
      .send({ name, description })
      .expect(201);
  }

  async function createField(
    tableId: string,
    name: string,
    fieldType: string,
    config?: Record<string, unknown>,
  ): Promise<Response> {
    return request(server())
      .post(`/api/tables/${tableId}/fields`)
      .set("Cookie", adminCookie)
      .send({ name, fieldType, config })
      .expect(201);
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
    const normal = await prisma.user.create({
      data: {
        username: normalUsername,
        displayName: "Tables and fields Normal User",
        passwordHash: await hashPassword(normalPassword),
        mustChangePassword: false,
      },
    });
    normalId = normal.id;

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    permissionService = app.get(PermissionService);

    adminCookie = getCookie(
      await request(server())
        .post("/api/auth/login")
        .send({ username: adminUsername, password: adminPassword })
        .expect(200),
    );
    normalCookie = getCookie(
      await request(server())
        .post("/api/auth/login")
        .send({ username: normalUsername, password: normalPassword })
        .expect(200),
    );
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it("enforces authenticated reads and administrator-only structure writes", async () => {
    await request(server())
      .get("/api/tables")
      .expect(401)
      .expect(expectCode("UNAUTHORIZED"));
    await request(server()).get("/api/tables").set("Cookie", adminCookie).expect(200);
    await request(server()).get("/api/tables").set("Cookie", normalCookie).expect(200, []);
    await request(server())
      .post("/api/tables")
      .set("Cookie", normalCookie)
      .send({ name: "Forbidden Table" })
      .expect(403)
      .expect(expectCode("FORBIDDEN"));
  });

  it("rolls back table creation when the default-field step fails", async () => {
    await prisma.$executeRaw`
      CREATE FUNCTION tables_fields_reject_default_field() RETURNS trigger AS $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM data_tables
          WHERE id = NEW.table_id AND name = 'Tables and fields Atomic Failure'
        ) THEN
          RAISE EXCEPTION 'tables_fields test default field failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `;
    await prisma.$executeRaw`
      CREATE TRIGGER tables_fields_reject_default_field_trigger
      BEFORE INSERT ON data_fields
      FOR EACH ROW EXECUTE FUNCTION tables_fields_reject_default_field()
    `;
    try {
      await request(server())
        .post("/api/tables")
        .set("Cookie", adminCookie)
        .send({ name: "Tables and fields Atomic Failure" })
        .expect(500);
      expect(
        await prisma.dataTable.count({ where: { name: "Tables and fields Atomic Failure" } }),
      ).toBe(0);
    } finally {
      await prisma.$executeRaw`
        DROP TRIGGER IF EXISTS tables_fields_reject_default_field_trigger ON data_fields
      `;
      await prisma.$executeRaw`DROP FUNCTION IF EXISTS tables_fields_reject_default_field()`;
    }
  });

  it("creates ordered tables with an atomic default primary field", async () => {
    const tableA = await createTable(`Tables and fields Table A ${suffix}`, "First table");
    const tableB = await createTable(`Tables and fields Table B ${suffix}`);
    const tableC = await createTable(`Tables and fields Table C ${suffix}`);
    tableDName = `Tables and fields Table D ${suffix}`;
    const tableD = await createTable(tableDName);
    tableAId = tableA.body.id as string;
    tableBId = tableB.body.id as string;
    tableCId = tableC.body.id as string;
    tableDId = tableD.body.id as string;
    tableASlug = tableA.body.slug as string;
    tableDSlug = tableD.body.slug as string;
    defaultFieldAId = tableA.body.primaryFieldId as string;

    expect(tableA.body).toMatchObject({
      slug: `tables-and-fields-table-a-${suffix}`,
      name: `Tables and fields Table A ${suffix}`,
      description: "First table",
      position: 0,
      fieldCount: 1,
      effectivePermission: "manage",
      primaryField: { name: "名称", fieldType: "text" },
    });
    expect([tableA, tableB, tableC, tableD].map((item) => item.body.position)).toEqual([
      0, 1, 2, 3,
    ]);

    const stored = await prisma.dataTable.findUniqueOrThrow({
      where: { id: tableAId },
      include: { fields: true },
    });
    expect(stored.primaryFieldId).toBe(defaultFieldAId);
    expect(stored.fields).toHaveLength(1);
    expect(stored.fields[0]).toMatchObject({
      id: defaultFieldAId,
      name: "名称",
      fieldType: "text",
      required: false,
      readonly: false,
      uniqueValue: false,
      config: {},
    });
    expect(
      await prisma.tablePermission.count({ where: { userId: normalId } }),
    ).toBe(0);
  });

  it("resolves a table by its URL slug without bypassing table permissions", async () => {
    await request(server())
      .get(`/api/tables/by-slug/${encodeURIComponent(tableASlug)}`)
      .set("Cookie", adminCookie)
      .expect(200)
      .expect((response: Response) => {
        expect(response.body).toMatchObject({ id: tableAId, slug: tableASlug });
      });
    await request(server())
      .get(`/api/tables/by-slug/${encodeURIComponent(tableDSlug)}`)
      .set("Cookie", normalCookie)
      .expect(403)
      .expect(expectCode("FORBIDDEN"));
  });

  it("maps case-insensitive table conflicts and supports explicit metadata updates", async () => {
    await request(server())
      .post("/api/tables")
      .set("Cookie", adminCookie)
      .send({ name: `TABLES AND FIELDS TABLE A ${suffix}` })
      .expect(409)
      .expect(expectCode("TABLE_NAME_ALREADY_EXISTS"));

    await request(server())
      .patch(`/api/tables/${tableAId}`)
      .set("Cookie", adminCookie)
      .send({ name: `Tables and fields Table A Updated ${suffix}`, description: "Updated" })
      .expect(200)
      .expect((response: Response) => {
        expect(response.body).toMatchObject({
          name: `Tables and fields Table A Updated ${suffix}`,
          description: "Updated",
        });
      });
    await request(server())
      .patch(`/api/tables/${tableAId}`)
      .set("Cookie", adminCookie)
      .send({ position: 99, primaryFieldId: randomUUID() })
      .expect(400)
      .expect(expectCode("VALIDATION_ERROR"));
  });

  it("filters table and field reads through the User administration PermissionService", async () => {
    await request(server())
      .put(`/api/users/${normalId}/permissions`)
      .set("Cookie", adminCookie)
      .send({
        permissions: [
          { tableId: tableAId, permission: "view" },
          { tableId: tableBId, permission: "edit" },
          { tableId: tableCId, permission: "manage" },
        ],
      })
      .expect(200);
    const visible = await request(server())
      .get("/api/tables")
      .set("Cookie", normalCookie)
      .expect(200);
    expect(visible.body.map((table: { id: string }) => table.id)).toEqual([
      tableAId,
      tableBId,
      tableCId,
    ]);
    await request(server())
      .get(`/api/tables/${tableAId}`)
      .set("Cookie", normalCookie)
      .expect(200);
    await request(server())
      .get(`/api/tables/${tableDId}`)
      .set("Cookie", normalCookie)
      .expect(403)
      .expect(expectCode("FORBIDDEN"));
    await request(server())
      .get(`/api/tables/${tableAId}/fields`)
      .set("Cookie", normalCookie)
      .expect(200);
    await request(server())
      .get(`/api/tables/${tableDId}/fields`)
      .set("Cookie", normalCookie)
      .expect(403)
      .expect(expectCode("FORBIDDEN"));
    await request(server())
      .post(`/api/tables/${tableAId}/fields`)
      .set("Cookie", normalCookie)
      .send({ name: "Forbidden Field", fieldType: "text" })
      .expect(403)
      .expect(expectCode("FORBIDDEN"));
  });

  it("validates complete table reorder payloads transactionally", async () => {
    const reversed = [tableDId, tableCId, tableBId, tableAId];
    await request(server())
      .patch("/api/tables/reorder")
      .set("Cookie", adminCookie)
      .send({ tableIds: reversed })
      .expect(200)
      .expect((response: Response) => {
        expect(response.body.map((table: { id: string }) => table.id)).toEqual(reversed);
      });
    for (const invalid of [
      [tableDId, tableDId, tableBId, tableAId],
      [tableDId, tableCId, tableBId],
      [tableDId, tableCId, tableBId, randomUUID()],
    ]) {
      await request(server())
        .patch("/api/tables/reorder")
        .set("Cookie", adminCookie)
        .send({ tableIds: invalid })
        .expect(400)
        .expect(expectCode("INVALID_REORDER_PAYLOAD"));
    }
    expect(
      (await prisma.dataTable.findMany({
        where: { deletedAt: null },
        orderBy: { position: "asc" },
      })).map((table) => table.id),
    ).toEqual(reversed);
  });

  it("creates only the eight Tables and fields field types with normalized configs", async () => {
    for (const [key, fieldType] of [
      ["text", "text"],
      ["long", "long_text"],
      ["number", "number"],
      ["currency", "currency"],
      ["date", "date"],
      ["checkbox", "checkbox"],
      ["single", "single_select"],
      ["multi", "multi_select"],
    ] as const) {
      const response = await createField(
        tableAId,
        `Tables and fields ${key} ${suffix}`,
        fieldType,
      );
      fields[key] = response.body.id as string;
    }
    const relationResponse = await createField(
      tableAId,
      `Relation ${suffix}`,
      "relation",
      { targetTableId: tableBId, multiple: false },
    );
    fields.relation = relationResponse.body.id as string;
    const listed = await request(server())
      .get(`/api/tables/${tableAId}/fields`)
      .set("Cookie", adminCookie)
      .expect(200);
    const byId = new Map(
      listed.body.map((field: { id: string; config: unknown }) => [field.id, field]),
    );
    expect(byId.get(fields.number)).toMatchObject({ config: { precision: 0 } });
    expect(byId.get(fields.currency)).toMatchObject({
      config: { currency: "CNY", precision: 2 },
    });
    expect(byId.get(fields.date)).toMatchObject({
      config: { includeTime: false, format: "YYYY-MM-DD" },
    });
    for (const key of ["text", "long", "checkbox", "single", "multi"]) {
      expect(byId.get(fields[key])).toMatchObject({ config: {} });
    }

  });

  it("rejects invalid configs, duplicate names, and field type mutation", async () => {
    for (const [name, fieldType, config] of [
      ["Bad Number Negative", "number", { precision: -1 }],
      ["Bad Number Decimal", "number", { precision: 1.5 }],
      ["Bad Currency", "currency", { currency: "cny" }],
      ["Bad Currency Precision", "currency", { precision: 7 }],
      ["Bad Date", "date", { format: "DD-MM-YYYY" }],
      ["Bad Unknown", "text", { unknown: true }],
    ] as const) {
      await request(server())
        .post(`/api/tables/${tableAId}/fields`)
        .set("Cookie", adminCookie)
        .send({ name: `${name} ${suffix}`, fieldType, config })
        .expect(400)
        .expect(expectCode("INVALID_FIELD_CONFIG"));
    }
    await request(server())
      .post(`/api/tables/${tableAId}/fields`)
      .set("Cookie", adminCookie)
      .send({ name: `TABLES AND FIELDS TEXT ${suffix}`, fieldType: "text" })
      .expect(409)
      .expect(expectCode("FIELD_NAME_ALREADY_EXISTS"));
    await request(server())
      .patch(`/api/fields/${fields.number}`)
      .set("Cookie", adminCookie)
      .send({ fieldType: "currency" })
      .expect(400)
      .expect(expectCode("FIELD_TYPE_CHANGE_CONFIG_REQUIRED"));
    await request(server())
      .patch(`/api/fields/${fields.number}`)
      .set("Cookie", adminCookie)
      .send({
        name: `Tables and fields Number Updated ${suffix}`,
        required: true,
        readonly: true,
        uniqueValue: true,
        config: { precision: 4 },
      })
      .expect(200)
      .expect((response: Response) => {
        expect(response.body).toMatchObject({
          fieldType: "number",
          required: true,
          readonly: true,
          uniqueValue: true,
          config: { precision: 4 },
        });
      });
  });

  it("reorders fields and enforces primary-field and dependency rules", async () => {
    const current = await request(server())
      .get(`/api/tables/${tableAId}/fields`)
      .set("Cookie", adminCookie)
      .expect(200);
    const reversed = current.body
      .map((field: { id: string }) => field.id)
      .reverse() as string[];
    await request(server())
      .patch(`/api/tables/${tableAId}/fields/reorder`)
      .set("Cookie", adminCookie)
      .send({ fieldIds: reversed })
      .expect(200);
    const otherTable = await prisma.dataTable.findUniqueOrThrow({
      where: { id: tableBId },
    });
    for (const invalid of [
      reversed.slice(1),
      [reversed[0], reversed[0], ...reversed.slice(2)],
      [otherTable.primaryFieldId as string, ...reversed.slice(1)],
    ]) {
      await request(server())
        .patch(`/api/tables/${tableAId}/fields/reorder`)
        .set("Cookie", adminCookie)
        .send({ fieldIds: invalid })
        .expect(400)
        .expect(expectCode("INVALID_REORDER_PAYLOAD"));
    }

    await request(server())
      .patch(`/api/tables/${tableAId}/primary-field`)
      .set("Cookie", adminCookie)
      .send({ fieldId: fields.currency })
      .expect(200)
      .expect((response: Response) => {
        expect(response.body.primaryFieldId).toBe(fields.currency);
      });
    expect(
      (await prisma.dataField.findUniqueOrThrow({ where: { id: fields.currency } }))
        .required,
    ).toBe(false);
    await request(server())
      .patch(`/api/tables/${tableAId}/primary-field`)
      .set("Cookie", adminCookie)
      .send({ fieldId: otherTable.primaryFieldId })
      .expect(400)
      .expect(expectCode("FIELD_NOT_IN_TABLE"));
    for (const fieldId of [fields.checkbox, fields.multi]) {
      await request(server())
        .patch(`/api/tables/${tableAId}/primary-field`)
        .set("Cookie", adminCookie)
        .send({ fieldId })
        .expect(400)
        .expect(expectCode("INVALID_PRIMARY_FIELD_TYPE"));
    }
    await request(server())
      .delete(`/api/fields/${fields.currency}`)
      .set("Cookie", adminCookie)
      .expect(409)
      .expect(expectCode("CANNOT_DELETE_PRIMARY_FIELD"));

    await request(server())
      .patch(`/api/tables/${tableAId}/primary-field`)
      .set("Cookie", adminCookie)
      .send({ fieldId: fields.text })
      .expect(200);

    const dependency = await createField(
      tableAId,
      `Tables and fields Dependency ${suffix}`,
      "text",
    );
    const view = await prisma.view.create({
      data: {
        tableId: tableAId,
        name: `Tables and fields View ${suffix}`,
        createdById: adminId,
        config: {},
      },
    });
    await prisma.viewFilter.create({
      data: { viewId: view.id, fieldId: dependency.body.id as string, operator: "eq" },
    });
    await prisma.viewSort.create({
      data: {
        viewId: view.id,
        fieldId: dependency.body.id as string,
        direction: "asc",
      },
    });
    await prisma.viewGroup.create({
      data: { viewId: view.id, fieldId: dependency.body.id as string },
    });
    await request(server())
      .delete(`/api/fields/${dependency.body.id as string}`)
      .set("Cookie", adminCookie)
      .expect(409)
      .expect((response: Response) => {
        expect(response.body).toMatchObject({
          code: "FIELD_IN_USE",
          details: {
            dependencies: expect.arrayContaining([
              "view_filter",
              "view_sort",
              "view_group",
            ]),
          },
        });
      });
  });

  it("soft-deletes non-primary fields and permits active-name reuse", async () => {
    const oldId = fields.long;
    const oldName = `Tables and fields long ${suffix}`;
    await request(server())
      .delete(`/api/fields/${oldId}`)
      .set("Cookie", adminCookie)
      .expect(200, { success: true });
    expect(
      (await prisma.dataField.findUniqueOrThrow({ where: { id: oldId } })).deletedAt,
    ).not.toBeNull();
    const listed = await request(server())
      .get(`/api/tables/${tableAId}/fields`)
      .set("Cookie", adminCookie)
      .expect(200);
    expect(listed.body.map((field: { id: string }) => field.id)).not.toContain(oldId);
    const replacement = await createField(tableAId, oldName, "long_text");
    expect(replacement.body.id).not.toBe(oldId);
    fields.long = replacement.body.id as string;
  });

  it("manages select options with safe colors, stable order, and soft delete", async () => {
    await request(server())
      .post(`/api/fields/${fields.text}/options`)
      .set("Cookie", adminCookie)
      .send({ label: "Invalid" })
      .expect(400)
      .expect(expectCode("FIELD_TYPE_HAS_NO_OPTIONS"));

    for (const [key, label, color] of [
      ["pending", "Pending", "gold"],
      ["progress", "In Progress", "blue"],
      ["done", "Done", "green"],
    ] as const) {
      const response = await request(server())
        .post(`/api/fields/${fields.single}/options`)
        .set("Cookie", adminCookie)
        .send({ label, color })
        .expect(201);
      options[key] = response.body.id as string;
    }
    const multiOption = await request(server())
      .post(`/api/fields/${fields.multi}/options`)
      .set("Cookie", adminCookie)
      .send({ label: "Tag", color: "cyan" })
      .expect(201);
    options.multi = multiOption.body.id as string;

    await request(server())
      .post(`/api/fields/${fields.single}/options`)
      .set("Cookie", adminCookie)
      .send({ label: "pending", color: "gold" })
      .expect(409)
      .expect(expectCode("FIELD_OPTION_ALREADY_EXISTS"));
    await request(server())
      .patch(`/api/field-options/${options.pending}`)
      .set("Cookie", adminCookie)
      .send({ label: "Queued", color: "purple" })
      .expect(200)
      .expect((response: Response) => {
        expect(response.body).toMatchObject({ label: "Queued", color: "purple" });
      });
    await request(server())
      .patch(`/api/field-options/${options.pending}`)
      .set("Cookie", adminCookie)
      .send({ color: "javascript:alert(1)" })
      .expect(400)
      .expect(expectCode("INVALID_FIELD_OPTION_COLOR"));

    const order = [options.done, options.progress, options.pending];
    await request(server())
      .patch(`/api/fields/${fields.single}/options/reorder`)
      .set("Cookie", adminCookie)
      .send({ optionIds: order })
      .expect(200)
      .expect((response: Response) => {
        expect(response.body.map((option: { id: string }) => option.id)).toEqual(order);
      });
    for (const invalid of [
      [options.done, options.done, options.pending],
      [options.done, options.progress],
      [options.done, options.progress, options.multi],
    ]) {
      await request(server())
        .patch(`/api/fields/${fields.single}/options/reorder`)
        .set("Cookie", adminCookie)
        .send({ optionIds: invalid })
        .expect(400)
        .expect(expectCode("INVALID_REORDER_PAYLOAD"));
    }

    await request(server())
      .get(`/api/fields/${fields.single}/options`)
      .set("Cookie", normalCookie)
      .expect(200);
    await request(server())
      .delete(`/api/field-options/${options.progress}`)
      .set("Cookie", adminCookie)
      .expect(200, { success: true });
    expect(
      (await request(server())
        .get(`/api/fields/${fields.single}/options`)
        .set("Cookie", adminCookie)
        .expect(200)).body.map((option: { id: string }) => option.id),
    ).not.toContain(options.progress);
    const recreated = await request(server())
      .post(`/api/fields/${fields.single}/options`)
      .set("Cookie", adminCookie)
      .send({ label: "In Progress", color: "blue" })
      .expect(201);
    expect(recreated.body.id).not.toBe(options.progress);

    await request(server())
      .delete(`/api/fields/${fields.multi}`)
      .set("Cookie", adminCookie)
      .expect(200);
    expect(
      await prisma.fieldOption.count({
        where: { fieldId: fields.multi, deletedAt: null },
      }),
    ).toBe(0);
  });

  it("connects new tables to the User administration permission matrix immediately", async () => {
    const table = await createTable(`Tables and fields Permission Table ${suffix}`);
    permissionTableId = table.body.id as string;
    const matrix = await request(server())
      .get(`/api/users/${normalId}/permissions`)
      .set("Cookie", adminCookie)
      .expect(200);
    expect(matrix.body.permissions).toContainEqual(
      expect.objectContaining({ tableId: permissionTableId, permission: null }),
    );
    await request(server())
      .put(`/api/users/${normalId}/permissions`)
      .set("Cookie", adminCookie)
      .send({ permissions: [{ tableId: permissionTableId, permission: "view" }] })
      .expect(200);
    expect(
      (await request(server())
        .get("/api/tables")
        .set("Cookie", normalCookie)
        .expect(200)).body.map((item: { id: string }) => item.id),
    ).toContain(permissionTableId);
    await request(server())
      .put(`/api/users/${normalId}/permissions`)
      .set("Cookie", adminCookie)
      .send({ permissions: [] })
      .expect(200);
    expect(
      (await request(server())
        .get("/api/tables")
        .set("Cookie", normalCookie)
        .expect(200)).body.map((item: { id: string }) => item.id),
    ).not.toContain(permissionTableId);
    await request(server())
      .put(`/api/users/${normalId}/permissions`)
      .set("Cookie", adminCookie)
      .send({ permissions: [{ tableId: permissionTableId, permission: "none" }] })
      .expect(400)
      .expect(expectCode("INVALID_TABLE_PERMISSION"));
  });

  it("soft-deletes tables while retaining permissions and allows name reuse", async () => {
    await request(server())
      .put(`/api/users/${normalId}/permissions`)
      .set("Cookie", adminCookie)
      .send({ permissions: [{ tableId: tableDId, permission: "view" }] })
      .expect(200);
    await request(server())
      .delete(`/api/tables/${tableDId}`)
      .set("Cookie", adminCookie)
      .expect(200, { success: true });
    expect(
      await prisma.tablePermission.count({
        where: { userId: normalId, tableId: tableDId, permission: "view" },
      }),
    ).toBe(1);
    await expect(permissionService.canViewTable(normalId, tableDId)).resolves.toBe(false);
    expect(
      (await request(server())
        .get("/api/tables")
        .set("Cookie", adminCookie)
        .expect(200)).body.map((table: { id: string }) => table.id),
    ).not.toContain(tableDId);
    await request(server())
      .get(`/api/tables/${tableDId}`)
      .set("Cookie", adminCookie)
      .expect(404)
      .expect(expectCode("TABLE_NOT_FOUND"));
    const replacement = await createTable(tableDName);
    expect(replacement.body.id).not.toBe(tableDId);
  });

  it("writes the complete table, field, option, primary, and reorder audit vocabulary", async () => {
    const audits = await prisma.auditLog.findMany({
      where: { userId: adminId },
      orderBy: { createdAt: "asc" },
    });
    const events = audits.map((audit) =>
      typeof audit.metadata === "object" &&
      audit.metadata !== null &&
      !Array.isArray(audit.metadata) &&
      "eventType" in audit.metadata
        ? audit.metadata.eventType
        : null,
    );
    expect(events).toEqual(
      expect.arrayContaining([
        "TABLE_CREATED",
        "TABLE_UPDATED",
        "TABLE_DELETED",
        "TABLES_REORDERED",
        "PRIMARY_FIELD_CHANGED",
        "FIELD_CREATED",
        "FIELD_UPDATED",
        "FIELD_DELETED",
        "FIELDS_REORDERED",
        "FIELD_OPTION_CREATED",
        "FIELD_OPTION_UPDATED",
        "FIELD_OPTION_DELETED",
        "FIELD_OPTIONS_REORDERED",
      ]),
    );
    const serialized = safeJson(audits);
    expect(serialized).not.toContain(adminPassword);
    expect(serialized).not.toContain(normalPassword);
    expect(serialized).not.toMatch(/\$argon2id\$/);
    expect(serialized).not.toMatch(/[0-9a-f]{64}/);
  });
});
