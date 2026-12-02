import { expect, test, type BrowserContext, type Page } from "@playwright/test";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing Views E2E environment: ${name}`);
  return value;
}

const adminUsername = required("VIEWS_E2E_ADMIN_USERNAME");
const adminPassword = required("VIEWS_E2E_ADMIN_PASSWORD");
const viewUsername = required("VIEWS_E2E_VIEW_USERNAME");
const tableName = required("VIEWS_E2E_TABLE_NAME");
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

async function visibleRecordIds(page: Page): Promise<Array<string | null>> {
  return page.locator("[data-record-id]").evaluateAll((rows) =>
    rows.map((row) => row.getAttribute("data-record-id")),
  );
}

async function expandAllGroups(page: Page): Promise<void> {
  const firstGroup = page.locator("[data-group-header]").first();
  await expect(firstGroup).toBeVisible();
  await firstGroup.locator(".data-grid-group-toggle").click({ button: "right" });
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "展开所有分组" }).click();
  await expect(menu).toHaveCount(0);
}

test("Views public View lifecycle, query persistence, and permission-aware read", async ({ browser }) => {
  test.setTimeout(180_000);
  const attemptId = attemptIdentifier();
  const attemptTableName = `${tableName} ${attemptId}`;
  const attemptViewUsername = `${viewUsername}_${attemptId}`;
  const contexts: BrowserContext[] = [];
  const adminContext = await browser.newContext();
  contexts.push(adminContext);
  const adminPage = await adminContext.newPage();
  let createdTableId: string | undefined;
  let createdTargetTableId: string | undefined;
  try {
    await login(adminPage, adminUsername, adminPassword);
    await expect(adminPage).not.toHaveURL(/\/login$/);

    const viewUser = await json<{ id: string }>(await adminContext.request.post(`${apiOrigin}/api/users`, {
      data: { username: attemptViewUsername, displayName: "Views E2E 查看用户" },
    }));

    await adminPage.goto("/admin/tables");
    await adminPage.getByRole("button", { name: /新增数据表/ }).click();
    const tableDialog = adminPage.getByRole("dialog", { name: "新增数据表" });
    await tableDialog.getByLabel("表名称").fill(attemptTableName);
    await tableDialog.getByRole("button", { name: "创建数据表" }).click();
    await expect(adminPage.getByText("数据表已创建")).toBeVisible();

    const tables = await json<Array<{ id: string; name: string; primaryFieldId: string }>>(await adminContext.request.get(`${apiOrigin}/api/tables`));
    const table = tables.find((candidate) => candidate.name === attemptTableName);
    expect(table).toBeDefined();
    const tableId = table!.id;
    createdTableId = tableId;
    const amount = await json<{ id: string }>(await adminContext.request.post(`${apiOrigin}/api/tables/${tableId}/fields`, { data: { name: "数量", fieldType: "number", config: { precision: 0 } } }));
    const status = await json<{ id: string }>(await adminContext.request.post(`${apiOrigin}/api/tables/${tableId}/fields`, { data: { name: "状态", fieldType: "single_select" } }));
    const pending = await json<{ id: string }>(await adminContext.request.post(`${apiOrigin}/api/fields/${status.id}/options`, { data: { label: "待处理", color: "blue" } }));
    const done = await json<{ id: string }>(await adminContext.request.post(`${apiOrigin}/api/fields/${status.id}/options`, { data: { label: "已完成", color: "green" } }));
    const recordA = await json<{ id: string; version: number }>(await adminContext.request.post(`${apiOrigin}/api/tables/${tableId}/records`, { data: { data: { [table!.primaryFieldId]: "A", [amount.id]: 30, [status.id]: pending.id } } }));
    await json<{ id: string; version: number }>(await adminContext.request.post(`${apiOrigin}/api/tables/${tableId}/records`, { data: { data: { [table!.primaryFieldId]: "B", [amount.id]: 10, [status.id]: done.id } } }));
    const recordC = await json<{ id: string; version: number }>(await adminContext.request.post(`${apiOrigin}/api/tables/${tableId}/records`, { data: { data: { [table!.primaryFieldId]: "C", [amount.id]: 20, [status.id]: pending.id } } }));

    await adminPage.goto(`/tables/${tableId}`);
    await expect(adminPage.getByRole("tab", { name: "全部记录" })).toBeVisible();
    await adminPage.getByRole("button", { name: /新建视图/ }).click();
    const viewDialog = adminPage.getByRole("dialog", { name: "新建 View" });
    await viewDialog.getByLabel("View 名称").fill("待处理");
    await viewDialog.getByRole("button", { name: /创\s*建/ }).click();
    await expect(adminPage.getByRole("tab", { name: "待处理" })).toBeVisible();

    await adminPage.getByRole("button", { name: "筛选" }).click();
    const filterDrawer = adminPage.getByRole("dialog", { name: "筛选" });
    await filterDrawer.getByRole("button", { name: /新增条件/ }).click();
    await filterDrawer.getByRole("combobox", { name: "筛选字段 1" }).locator(".." ).click({ force: true });
    await adminPage.locator(".ant-select-dropdown:visible").getByText("状态", { exact: true }).click();
    await filterDrawer.getByRole("combobox", { name: "筛选操作 1" }).locator(".." ).click({ force: true });
    await adminPage.locator(".ant-select-dropdown:visible").getByText("是", { exact: true }).click();
    await filterDrawer.getByRole("combobox", { name: "状态筛选值" }).locator("..").click({ force: true });
    await adminPage.locator(".ant-select-dropdown:visible").getByText("待处理", { exact: true }).click();
    await filterDrawer.getByRole("button", { name: "Close" }).click();
    await expect(adminPage.getByText("已保存", { exact: true })).toBeVisible();

    const views = await json<Array<{ id: string; name: string; config: Record<string, unknown>; filters: Array<{ fieldId: string; operator: string; value?: unknown }>; sorts: Array<{ fieldId: string; direction: string }>; groups: Array<{ fieldId: string; direction: string }> }>>(await adminContext.request.get(`${apiOrigin}/api/tables/${tableId}/views`));
    const saved = views.find((view) => view.name === "待处理");
    expect(saved).toBeDefined();
    const firstPersonal = await json<{ config: Record<string, unknown>; filters: Array<{ fieldId: string; operator: string; value?: unknown }>; sorts: Array<{ fieldId: string; direction: string }>; groups: Array<{ fieldId: string; direction: string }> }>(
      await adminContext.request.get(`${apiOrigin}/api/tables/${tableId}/personal-view`),
    );
    expect(firstPersonal.filters[0]).toMatchObject({ fieldId: status.id, operator: "is", value: pending.id });
    const savedFilterQuery = await json<{ items: Array<{ id: string }>; total: number }>(await adminContext.request.post(`${apiOrigin}/api/tables/${tableId}/records/query`, {
      data: { filters: firstPersonal.filters.map(({ fieldId, operator, value }) => ({ fieldId, operator, value })) },
    }));
    expect(savedFilterQuery.total).toBe(2);
    expect(savedFilterQuery.items.map(({ id }) => id)).toEqual([recordA.id, recordC.id]);

    await adminPage.getByRole("button", { name: "排序" }).click();
    const sortDrawer = adminPage.getByRole("dialog", { name: "排序" });
    await sortDrawer.getByRole("button", { name: /新增排序/ }).click();
    await sortDrawer.getByRole("combobox", { name: "排序字段 1" }).locator("..").click({ force: true });
    await adminPage.locator(".ant-select-dropdown:visible").getByText("数量", { exact: true }).click();
    await sortDrawer.getByRole("combobox", { name: "排序方向 1" }).locator("..").click({ force: true });
    await adminPage.locator(".ant-select-dropdown:visible").getByText("降序", { exact: true }).click();
    await sortDrawer.getByRole("button", { name: "Close" }).click();
    await expect(adminPage.getByText("已保存", { exact: true })).toBeVisible();
    await expect.poll(() => visibleRecordIds(adminPage)).toEqual([recordA.id, recordC.id]);

    await adminPage.getByRole("button", { name: "分组" }).click();
    const groupDrawer = adminPage.getByRole("dialog", { name: "分组" });
    await groupDrawer.getByRole("button", { name: /新增分组/ }).click();
    await groupDrawer.getByRole("combobox", { name: "分组字段 1" }).locator("..").click({ force: true });
    await adminPage.locator(".ant-select-dropdown:visible").getByText("状态", { exact: true }).click();
    await groupDrawer.getByRole("button", { name: "Close" }).click();
    await expect(adminPage.locator("[data-group-header]").filter({ hasText: "待处理" })).toHaveCount(1);
    await expect(adminPage.locator("[data-record-id]")).toHaveCount(0);
    await expandAllGroups(adminPage);

    await adminPage.getByRole("button", { name: "筛选" }).click();
    await filterDrawer.getByRole("button", { name: /新增条件/ }).click();
    await filterDrawer.getByRole("combobox", { name: "筛选字段 2" }).locator("..").click({ force: true });
    await adminPage.locator(".ant-select-dropdown:visible").getByText("数量", { exact: true }).click();
    await filterDrawer.getByRole("combobox", { name: "筛选操作 2" }).locator("..").click({ force: true });
    await adminPage.locator(".ant-select-dropdown:visible").getByText("大于", { exact: true }).click();
    await filterDrawer.getByRole("spinbutton", { name: "数量筛选值" }).fill("25");
    await filterDrawer.getByRole("button", { name: "Close" }).click();
    await expandAllGroups(adminPage);
    await expect.poll(() => visibleRecordIds(adminPage)).toEqual([recordA.id]);
    await adminPage.getByRole("button", { name: "筛选" }).click();
    await filterDrawer.getByText("满足任一条件").click();
    await filterDrawer.getByRole("button", { name: "Close" }).click();
    await expandAllGroups(adminPage);
    await expect.poll(() => visibleRecordIds(adminPage)).toEqual([recordA.id, recordC.id]);
    await expect(adminPage.getByText("已保存", { exact: true })).toBeVisible();

    await adminPage.getByRole("button", { name: "字段" }).click();
    const fieldsDrawer = adminPage.getByRole("dialog", { name: "字段" });
    await fieldsDrawer.getByRole("button", { name: "隐藏状态" }).click();
    await fieldsDrawer.getByRole("button", { name: "数量上移" }).click();
    await fieldsDrawer.getByRole("button", { name: "冻结到数量" }).click();
    await fieldsDrawer.getByRole("button", { name: "Close" }).click();
    const resizeHandle = adminPage.getByLabel("调整数量列宽");
    const resizeBox = await resizeHandle.boundingBox();
    expect(resizeBox).not.toBeNull();
    const startX = resizeBox!.x + resizeBox!.width / 2;
    const clientY = resizeBox!.y + resizeBox!.height / 2;
    await resizeHandle.dispatchEvent("mousedown", { button: 0, buttons: 1, clientX: startX, clientY });
    await adminPage.evaluate(`
      window.dispatchEvent(new MouseEvent("mousemove", {
        bubbles: true,
        buttons: 1,
        clientX: ${startX + 40},
        clientY: ${clientY},
      }));
      window.dispatchEvent(new MouseEvent("mouseup", {
        bubbles: true,
        button: 0,
        clientX: ${startX + 40},
        clientY: ${clientY},
      }));
    `);
    const resizedHeader = adminPage.getByRole("columnheader", { name: /数量/ });
    await expect.poll(async () => (await resizedHeader.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(210);
    await expect(adminPage.getByText("已保存", { exact: true })).toBeVisible();
    await expect.poll(async () => {
      const response = await adminContext.request.get(`${apiOrigin}/api/tables/${tableId}/personal-view`);
      if (!response.ok()) return [];
      const personal = await response.json() as { config: { hiddenFieldIds?: string[] } };
      return personal.config.hiddenFieldIds ?? [];
    }).toContain(status.id);
    const finalPersonal = await json<{ config: Record<string, unknown>; filters: Array<{ fieldId: string; operator: string; value?: unknown }>; sorts: Array<{ fieldId: string; direction: string }>; groups: Array<{ fieldId: string; direction: string }> }>(
      await adminContext.request.get(`${apiOrigin}/api/tables/${tableId}/personal-view`),
    );
    await json(await adminContext.request.patch(`${apiOrigin}/api/views/${saved!.id}`, {
      data: {
        config: finalPersonal.config,
        filters: finalPersonal.filters,
        sorts: finalPersonal.sorts,
        groups: finalPersonal.groups,
      },
    }));
    await adminPage.reload();
    await expect(adminPage.getByRole("columnheader", { name: /状态/ })).toHaveCount(0);
    const amountHeader = adminPage.getByRole("columnheader", { name: /数量/ });
    await expect(amountHeader).toHaveCSS("position", "sticky");
    expect((await amountHeader.boundingBox())!.width).toBeGreaterThanOrEqual(210);
    await adminPage.getByRole("tab", { name: "全部记录" }).click();
    await expect(adminPage.getByRole("columnheader", { name: /状态/ })).toBeVisible();
    await adminPage.getByRole("tab", { name: "待处理" }).click();
    await expect(adminPage.getByRole("columnheader", { name: /状态/ })).toHaveCount(0);

    await json(await adminContext.request.put(`${apiOrigin}/api/users/${viewUser.id}/permissions`, { data: { permissions: [{ tableId, permission: "view" }] } }));

    const userContext = await browser.newContext();
    contexts.push(userContext);
    const userPage = await userContext.newPage();
    await login(userPage, attemptViewUsername, `${attemptViewUsername}@itest`);
    await expect(userPage).toHaveURL(new RegExp(`/tables/${tableId}(?:\\?view=[^&]+)?$`));
    const visibleTables = await json<Array<{ id: string }>>(await userContext.request.get(`${apiOrigin}/api/tables`));
    expect(visibleTables.some((candidate) => candidate.id === tableId)).toBe(true);
    await expect(userPage.getByRole("heading", { name: attemptTableName })).toBeVisible();
    await expect((await userContext.request.post(`${apiOrigin}/api/tables/${tableId}/fields`, { data: { name: "未授权", fieldType: "text" } })).status()).toBe(403);

    await userPage.goto(`/tables/${tableId}?view=${saved!.id}`);
    await expect(userPage.locator("[data-record-id]")).toHaveCount(0);
    await expandAllGroups(userPage);
    await expect.poll(() => visibleRecordIds(userPage)).toEqual([recordA.id, recordC.id]);
    await userPage.getByRole("button", { name: "排序" }).click();
    const userSortDrawer = userPage.getByRole("dialog", { name: "排序" });
    await expect(userSortDrawer).toBeVisible();
    await userSortDrawer.getByRole("combobox", { name: "排序方向 1" }).locator("xpath=../../..").dispatchEvent("mousedown");
    await userPage.locator(".ant-select-dropdown:visible").getByText("升序", { exact: true }).click();
    await userSortDrawer.getByRole("button", { name: "Close" }).click();
    await expect(userPage.getByText("已保存", { exact: true })).toBeVisible();
    await expect.poll(() => visibleRecordIds(userPage)).toEqual([recordC.id, recordA.id]);
    await userPage.reload();
    await expect(userPage.locator("[data-record-id]")).toHaveCount(0);
    await expandAllGroups(userPage);
    await expect.poll(() => visibleRecordIds(userPage)).toEqual([recordC.id, recordA.id]);
    expect((await userContext.request.post(`${apiOrigin}/api/tables/${tableId}/views`, { data: { name: "禁止创建" } })).status()).toBe(403);
    expect((await userContext.request.patch(`${apiOrigin}/api/views/${saved!.id}`, { data: { name: "禁止修改" } })).status()).toBe(403);
    expect((await userContext.request.delete(`${apiOrigin}/api/views/${saved!.id}`)).status()).toBe(403);

    const targetTable = await json<{ id: string; primaryFieldId: string }>(await adminContext.request.post(`${apiOrigin}/api/tables`, { data: { name: `${attemptTableName} Target` } }));
    createdTargetTableId = targetTable.id;
    const targetRecord = await json<{ id: string }>(await adminContext.request.post(`${apiOrigin}/api/tables/${targetTable.id}/records`, { data: { data: { [targetTable.primaryFieldId]: "Alpha Target" } } }));
    const relationField = await json<{ id: string }>(await adminContext.request.post(`${apiOrigin}/api/tables/${tableId}/fields`, { data: { name: "关联测试", fieldType: "relation", config: { targetTableId: targetTable.id, multiple: false } } }));
    await json(await adminContext.request.patch(`${apiOrigin}/api/records/${recordA.id}`, { data: { version: recordA.version, data: { [relationField.id]: targetRecord.id } } }));
    const relationView = await json<{ id: string }>(await adminContext.request.post(`${apiOrigin}/api/tables/${tableId}/views`, { data: { name: "关联筛选", filters: [{ fieldId: relationField.id, operator: "contains_any", value: [targetRecord.id] }] } }));
    await json(await adminContext.request.put(`${apiOrigin}/api/users/${viewUser.id}/permissions`, { data: { permissions: [{ tableId, permission: "view" }, { tableId: targetTable.id, permission: "view" }] } }));
    expect((await userContext.request.delete(`${apiOrigin}/api/tables/${tableId}/personal-view`)).status()).toBe(200);
    await userPage.goto(`/tables/${tableId}?view=${relationView.id}`);
    await expect(userPage.locator(`[data-record-id="${recordA.id}"]`)).toBeVisible();
    await json(await adminContext.request.put(`${apiOrigin}/api/users/${viewUser.id}/permissions`, { data: { permissions: [{ tableId, permission: "view" }] } }));
    await userPage.reload();
    await expect(userPage.getByText("当前视图包含你无权访问的关联筛选条件")).toBeVisible();
    const redactedViewsResponse = await userContext.request.get(`${apiOrigin}/api/tables/${tableId}/views`);
    expect(redactedViewsResponse.status()).toBe(200);
    const redactedViewsText = await redactedViewsResponse.text();
    expect(redactedViewsText).not.toContain(targetRecord.id);
    expect(redactedViewsText).not.toContain("Alpha Target");
    await userPage.getByRole("tab", { name: "全部记录" }).click();
    await expect(userPage.locator("[data-record-id]")).toHaveCount(3);

    const layoutField = await json<{ id: string }>(await adminContext.request.post(`${apiOrigin}/api/tables/${tableId}/fields`, { data: { name: "布局临时字段", fieldType: "text" } }));
    const latestSaved = await json<{ config: { filterConjunction: "all" | "any"; hiddenFieldIds: string[]; fieldOrder: string[]; columnWidths: Record<string, number>; frozenFieldIds: string[] }; filters: Array<{ fieldId: string; operator: string; value?: unknown }>; sorts: Array<{ fieldId: string; direction: string }>; groups: Array<{ fieldId: string; direction: string }> }>(await adminContext.request.get(`${apiOrigin}/api/views/${saved!.id}`));
    await json(await adminContext.request.patch(`${apiOrigin}/api/views/${saved!.id}`, { data: {
      config: {
        ...latestSaved.config,
        hiddenFieldIds: [...latestSaved.config.hiddenFieldIds, layoutField.id],
        fieldOrder: [...latestSaved.config.fieldOrder, layoutField.id],
        columnWidths: { ...latestSaved.config.columnWidths, [layoutField.id]: 180 },
      },
      filters: latestSaved.filters.map(({ fieldId, operator, value }) => ({ fieldId, operator, ...(value === undefined ? {} : { value }) })),
      sorts: latestSaved.sorts.map(({ fieldId, direction }) => ({ fieldId, direction })),
      groups: latestSaved.groups.map(({ fieldId, direction }) => ({ fieldId, direction })),
    } }));
    await json(await adminContext.request.delete(`${apiOrigin}/api/fields/${layoutField.id}`));
    const prunedSaved = await json<{ config: unknown }>(await adminContext.request.get(`${apiOrigin}/api/views/${saved!.id}`));
    expect(JSON.stringify(prunedSaved.config)).not.toContain(layoutField.id);
    const dependencyResponse = await adminContext.request.delete(`${apiOrigin}/api/fields/${status.id}`);
    expect(dependencyResponse.status()).toBe(409);
    expect((await dependencyResponse.json() as { code: string }).code).toBe("FIELD_IN_USE");

    await json(await adminContext.request.put(`${apiOrigin}/api/users/${viewUser.id}/permissions`, { data: { permissions: [] } }));
    expect((await userContext.request.get(`${apiOrigin}/api/tables`)).status()).toBe(200);
    const hiddenTables = await json<Array<{ id: string }>>(await userContext.request.get(`${apiOrigin}/api/tables`));
    expect(hiddenTables.some((candidate) => candidate.id === tableId)).toBe(false);
    await json(await adminContext.request.delete(`${apiOrigin}/api/views/${relationView.id}`));
    await json(await adminContext.request.delete(`${apiOrigin}/api/fields/${relationField.id}`));
    await json(await adminContext.request.delete(`${apiOrigin}/api/tables/${targetTable.id}`));
    createdTargetTableId = undefined;
    await json(await adminContext.request.delete(`${apiOrigin}/api/tables/${tableId}`));
    createdTableId = undefined;
  } finally {
    for (const tableId of [createdTargetTableId, createdTableId]) {
      if (tableId) await adminContext.request.delete(`${apiOrigin}/api/tables/${tableId}`).catch(() => undefined);
    }
    await Promise.allSettled(contexts.map((context) => context.close()));
  }
});
