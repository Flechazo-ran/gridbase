import { expect, test, type BrowserContext, type Page } from "@playwright/test";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing Formulas E2E environment: ${name}`);
  return value;
}

const adminUsername = required("VIEWS_E2E_ADMIN_USERNAME");
const adminPassword = required("VIEWS_E2E_ADMIN_PASSWORD");
const userUsername = required("FORMULAS_E2E_USER_USERNAME");
const tableName = required("FORMULAS_E2E_TABLE_NAME");
const apiOrigin = process.env.TEST_E2E_API_ORIGIN ?? process.env.API_ORIGIN ?? "http://localhost:3101";

function attemptIdentifier(): string {
  return `${Date.now().toString(36)}-${test.info().retry}`;
}

async function login(page: Page, username: string, password: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("用户名").fill(username);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: /登录/ }).click();
}

async function json<T>(response: Awaited<ReturnType<BrowserContext["request"]["get"]>>): Promise<T> {
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<T>;
}

function fieldRow(page: Page, name: string) {
  return page.locator(".schema-field-pane").getByRole("row").filter({ hasText: name }).first();
}

test("Formulas safe Formula lifecycle, computed values, errors, and permissions", async ({ browser }) => {
  test.setTimeout(180_000);
  const attemptId = attemptIdentifier();
  const attemptTableName = `${tableName} ${attemptId}`;
  const attemptUsername = `${userUsername}_${attemptId}`;
  const adminContext = await browser.newContext();
  const userContext = await browser.newContext();
  let createdTableId: string | undefined;
  try {
    await adminContext.grantPermissions(["clipboard-read", "clipboard-write"]);
    const adminPage = await adminContext.newPage();
    const userPage = await userContext.newPage();
    await login(adminPage, adminUsername, adminPassword);
    await expect(adminPage).not.toHaveURL(/\/login$/);
    const formulaUser = await json<{ id: string }>(await adminContext.request.post(`${apiOrigin}/api/users`, {
      data: { username: attemptUsername, displayName: "Formulas E2E 用户" },
    }));

    await test.step("Admin creates a table and a Formula through the schema UI", async () => {
      await adminPage.goto("/admin/tables");
      await adminPage.getByRole("button", { name: /新增数据表/ }).click();
      const tableDialog = adminPage.getByRole("dialog", { name: "新增数据表" });
      await tableDialog.getByLabel("表名称").fill(attemptTableName);
      await tableDialog.getByRole("button", { name: "创建数据表" }).click();
      await expect(adminPage.getByText("数据表已创建")).toBeVisible();

      const tables = await json<Array<{ id: string; name: string; primaryFieldId: string }>>(await adminContext.request.get(`${apiOrigin}/api/tables`));
      const table = tables.find((candidate) => candidate.name === attemptTableName);
      expect(table).toBeDefined();
      createdTableId = table!.id;
      const amount = await json<{ id: string }>(await adminContext.request.post(`${apiOrigin}/api/tables/${table!.id}/fields`, { data: { name: "数量", fieldType: "number", config: { precision: 2 } } }));
      const unitPrice = await json<{ id: string }>(await adminContext.request.post(`${apiOrigin}/api/tables/${table!.id}/fields`, { data: { name: "单价", fieldType: "currency", config: { currency: "CNY", precision: 2 } } }));
      const divisor = await json<{ id: string }>(await adminContext.request.post(`${apiOrigin}/api/tables/${table!.id}/fields`, { data: { name: "除数", fieldType: "number" } }));
      await adminPage.reload();
      await adminPage.locator(".schema-table-item").filter({ hasText: attemptTableName }).click();
      await expect(fieldRow(adminPage, "数量")).toBeVisible();
      await adminPage.getByRole("button", { name: /新增字段/ }).click();
      const fieldDialog = adminPage.getByRole("dialog", { name: "新增字段" });
      await fieldDialog.getByLabel("字段名称").fill("计算数量");
      await fieldDialog.getByRole("combobox", { name: "字段类型" }).locator("..").click();
      await adminPage.locator(".ant-select-dropdown:visible").getByText("公式", { exact: true }).click();
      const resultType = fieldDialog.getByRole("combobox", { name: "结果类型" });
      await resultType
        .locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' ant-select ')]")
        .locator(".ant-select-selector")
        .click();
      const resultTypeListId = await resultType.getAttribute("aria-controls");
      expect(resultTypeListId).toBeTruthy();
      await adminPage
        .locator(`#${resultTypeListId}`)
        .locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' ant-select-dropdown ')]")
        .locator(".ant-select-item-option")
        .filter({ hasText: "金额" })
        .click();
      await expect(fieldDialog.getByLabel("结果货币代码")).toHaveValue("CNY");
      await expect(fieldDialog.getByRole("spinbutton", { name: "结果小数位数" })).toHaveValue("2");
      await fieldDialog.getByLabel("公式表达式").fill(`FIELD("${amount.id}") * FIELD("${unitPrice.id}")`);
      await fieldDialog.getByRole("button", { name: "验证公式" }).click();
      await adminPage.waitForTimeout(250);
      await fieldDialog.getByRole("button", { name: "创建字段" }).click();
      await expect(adminPage.getByText("字段已创建")).toBeVisible();
      await expect(fieldRow(adminPage, "计算数量")).toContainText("公式");
      expect(divisor.id).toMatch(/[0-9a-f-]{36}/);
    });

    const tables = await json<Array<{ id: string; name: string; primaryFieldId: string }>>(await adminContext.request.get(`${apiOrigin}/api/tables`));
    const table = tables.find((candidate) => candidate.name === attemptTableName);
    const tableId = table!.id;
    const fields = await json<Array<{ id: string; name: string; fieldType: string; config: Record<string, unknown> }>>(await adminContext.request.get(`${apiOrigin}/api/tables/${tableId}/fields`));
    const primary = fields.find((field) => field.id === table!.primaryFieldId)!;
    const amount = fields.find((field) => field.name === "数量")!;
    const unitPrice = fields.find((field) => field.name === "单价")!;
    const divisor = fields.find((field) => field.name === "除数")!;
    const formula = fields.find((field) => field.name === "计算数量")!;
    const chainFormula = await json<{ id: string }>(await adminContext.request.post(`${apiOrigin}/api/tables/${tableId}/fields`, {
      data: { name: "折后金额", fieldType: "formula", config: { expression: `FIELD("${formula.id}") * 0.9`, resultType: "currency", currency: "CNY", precision: 2 } },
    }));
    let formulaRecordId = "";

    await test.step("Computed values recalculate and are never stored", async () => {
      const created = await json<{ id: string; version: number; data: Record<string, unknown> }>(await adminContext.request.post(`${apiOrigin}/api/tables/${tableId}/records`, { data: { data: { [primary.id]: "Formula Row", [amount.id]: 3, [unitPrice.id]: 12.5, [divisor.id]: 1 } } }));
      formulaRecordId = created.id;
      expect(created.data[formula.id]).toBe(37.5);
      expect(created.data[chainFormula.id]).toBe(33.75);
      const stored = await json<{ data: Record<string, unknown> }>(await adminContext.request.get(`${apiOrigin}/api/records/${created.id}`));
      expect(stored.data[formula.id]).toBe(37.5);
      const updated = await json<{ version: number; data: Record<string, unknown> }>(await adminContext.request.patch(`${apiOrigin}/api/records/${created.id}`, { data: { version: created.version, data: { [amount.id]: 4 } } }));
      expect(updated.version).toBe(2);
      expect(updated.data[formula.id]).toBe(50);
      expect(updated.data[chainFormula.id]).toBe(45);
      const raw = await adminContext.request.get(`${apiOrigin}/api/records/${created.id}`);
      expect((await raw.json()).data[formula.id]).toBe(50);
    });

    await test.step("Runtime errors stay in the cell and View tools exclude Formula query fields", async () => {
      const error = await json<{ id: string }>(await adminContext.request.post(`${apiOrigin}/api/tables/${tableId}/fields`, { data: { name: "错误计算", fieldType: "formula", config: { expression: `FIELD("${amount.id}") / FIELD("${divisor.id}")`, resultType: "number" } } }));
      await adminContext.request.post(`${apiOrigin}/api/tables/${tableId}/records`, { data: { data: { [primary.id]: "Error Row", [amount.id]: 4, [divisor.id]: 0 } } });
      await adminPage.goto(`/tables/${tableId}`);
      await expect(adminPage.getByRole("columnheader", { name: /计算数量/ })).toBeVisible();
      await expect(adminPage.getByRole("columnheader", { name: /折后金额/ })).toBeVisible();
      await expect(adminPage.getByText("¥50.00", { exact: true })).toBeVisible();
      await expect(adminPage.getByText("#ERROR!")).toBeVisible();
      await adminPage.getByRole("button", { name: "筛选" }).click();
      const filterDrawer = adminPage.getByRole("dialog", { name: "筛选" });
      await filterDrawer.getByRole("button", { name: /新增条件/ }).click();
      await filterDrawer
        .getByRole("combobox", { name: "筛选字段 1" })
        .locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' ant-select ')]")
        .locator(".ant-select-selector")
        .click();
      await expect(adminPage.locator(".ant-select-dropdown:visible").getByText("计算数量", { exact: true })).toHaveCount(0);
      await adminPage.keyboard.press("Escape");
      await filterDrawer.getByRole("button", { name: "移除筛选" }).click();
      await filterDrawer.getByRole("button", { name: "Close" }).click();
      for (const tool of ["排序", "分组"] as const) {
        await adminPage.getByRole("button", { name: tool }).click();
        const drawer = adminPage.getByRole("dialog", { name: tool });
        await drawer.getByRole("button", { name: tool === "排序" ? /新增排序/ : /新增分组/ }).click();
        await drawer.getByRole("combobox", { name: tool === "排序" ? "排序字段 1" : "分组字段 1" }).locator("..").click({ force: true });
        await expect(adminPage.locator(".ant-select-dropdown:visible").getByText("计算数量", { exact: true })).toHaveCount(0);
        await adminPage.keyboard.press("Escape");
        await drawer.getByRole("button", { name: "移除规则" }).click();
        await drawer.getByRole("button", { name: "Close" }).click();
      }
      await adminPage.getByRole("button", { name: "字段" }).click();
      const fieldsDrawer = adminPage.getByRole("dialog", { name: "字段" });
      await expect(fieldsDrawer.getByText("计算数量")).toBeVisible();
      await fieldsDrawer.getByRole("button", { name: "隐藏计算数量" }).click();
      await fieldsDrawer.getByRole("button", { name: "Close" }).click();
      await adminPage.getByRole("button", { name: "保存", exact: true }).click();
      await adminPage.reload();
      await expect(adminPage.getByRole("columnheader", { name: /计算数量/ })).toHaveCount(0);

      const definition = await json<{
        config: { filterConjunction: "all" | "any"; hiddenFieldIds: string[]; fieldOrder: string[]; columnWidths: Record<string, number>; frozenFieldIds: string[] };
        filters: Array<{ fieldId: string; operator: string; value?: unknown }>;
        sorts: Array<{ fieldId: string; direction: string }>;
        groups: Array<{ fieldId: string; direction: string }>;
      }>(await adminContext.request.get(`${apiOrigin}/api/tables/${tableId}/personal-view`));
      await json(await adminContext.request.put(`${apiOrigin}/api/tables/${tableId}/personal-view`, {
        data: {
          config: {
            ...definition.config,
            hiddenFieldIds: definition.config.hiddenFieldIds.filter((fieldId) => fieldId !== formula.id),
            fieldOrder: [formula.id, ...definition.config.fieldOrder.filter((fieldId) => fieldId !== formula.id)],
            columnWidths: { ...definition.config.columnWidths, [formula.id]: 200 },
            frozenFieldIds: [formula.id],
          },
          filters: definition.filters,
          sorts: definition.sorts,
          groups: definition.groups,
        },
      }));
      await adminPage.reload();
      const formulaHeader = adminPage.getByRole("columnheader", { name: /计算数量/ });
      await expect(formulaHeader).toHaveCSS("position", "sticky");
      expect((await formulaHeader.boundingBox())!.width).toBeGreaterThanOrEqual(200);

      const headers = await adminPage.getByRole("columnheader").allTextContents();
      const formulaColumn = headers.findIndex((header) => header.includes("计算数量"));
      expect(formulaColumn).toBeGreaterThanOrEqual(2);
      const formulaCell = adminPage.locator(`[data-record-id="${formulaRecordId}"]`).locator(".grid-data-cell-inner").nth(formulaColumn - 2);
      await formulaCell.dblclick();
      await expect(formulaCell.locator("input, textarea")).toHaveCount(0);
      await formulaCell.click();
      await adminPage.keyboard.press("Meta+C");
      await expect.poll(() => adminPage.evaluate<string>("navigator.clipboard.readText()"), { timeout: 5_000 }).toBe("50");
      await adminPage.evaluate(
        async (text) => (navigator as unknown as { clipboard: { writeText(value: string): Promise<void> } }).clipboard.writeText(text),
        "999",
      );
      await adminPage.getByRole("grid", { name: "数据记录表格" }).press("Meta+V");
      await expect(adminPage.getByText(/公式字段为只读字段/)).toBeVisible();
      expect(error.id).toMatch(/[0-9a-f-]{36}/);
    });

    await test.step("Formula writes and cycles are rejected", async () => {
      const records = await json<{ items: Array<{ id: string; version: number }> }>(await adminContext.request.get(`${apiOrigin}/api/tables/${tableId}/records`));
      const target = records.items[0]!;
      const rejected = await adminContext.request.patch(`${apiOrigin}/api/records/${target.id}`, { data: { version: target.version, data: { [formula.id]: 99 } } });
      expect(rejected.status()).toBe(400);
      expect((await rejected.json()).code).toBe("FIELD_TYPE_NOT_WRITABLE");
      await json(await adminContext.request.patch(`${apiOrigin}/api/fields/${amount.id}`, { data: { name: "数量A" } }));
      const renamed = await json<{ data: Record<string, unknown> }>(await adminContext.request.get(`${apiOrigin}/api/records/${formulaRecordId}`));
      expect(renamed.data[formula.id]).toBe(50);
      const cycle = await adminContext.request.patch(`${apiOrigin}/api/fields/${formula.id}`, { data: { config: { expression: `FIELD("${chainFormula.id}")`, resultType: "currency", currency: "CNY", precision: 2 } } });
      expect(cycle.status()).toBe(409);
      expect((await cycle.json()).code).toBe("FORMULA_CYCLE_DETECTED");
      const unchanged = await json<{ data: Record<string, unknown> }>(await adminContext.request.get(`${apiOrigin}/api/records/${formulaRecordId}`));
      expect(unchanged.data[formula.id]).toBe(50);
    });

    await test.step("View user can read but cannot manage Formula schema", async () => {
      await json(await adminContext.request.put(`${apiOrigin}/api/users/${formulaUser.id}/permissions`, { data: { permissions: [{ tableId, permission: "view" }] } }));
      await login(userPage, attemptUsername, `${attemptUsername}@itest`);
      await expect(userPage).not.toHaveURL(/\/login$/);
      await expect(userPage).not.toHaveURL(/\/change-password$/);
      const visible = await json<Array<{ id: string }>>(await userContext.request.get(`${apiOrigin}/api/tables`));
      expect(visible.some((candidate) => candidate.id === tableId)).toBe(true);
      expect((await userContext.request.post(`${apiOrigin}/api/tables/${tableId}/fields`, { data: { name: "禁止", fieldType: "formula", config: { expression: "1", resultType: "number" } } })).status()).toBe(403);
      await userPage.goto("/admin/tables");
      await expect(userPage.getByText("无管理员权限")).toBeVisible();
      await json(await adminContext.request.put(`${apiOrigin}/api/users/${formulaUser.id}/permissions`, { data: { permissions: [] } }));
      const hidden = await json<Array<{ id: string }>>(await userContext.request.get(`${apiOrigin}/api/tables`));
      expect(hidden.some((candidate) => candidate.id === tableId)).toBe(false);
    });

    await adminContext.request.delete(`${apiOrigin}/api/tables/${tableId}`);
    createdTableId = undefined;
  } finally {
    if (createdTableId) await adminContext.request.delete(`${apiOrigin}/api/tables/${createdTableId}`).catch(() => undefined);
    await Promise.allSettled([adminContext.close(), userContext.close()]);
  }
});
