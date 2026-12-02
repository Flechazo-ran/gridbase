import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page } from "@playwright/test";

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing Relations E2E environment: ${name}`);
  return value;
}

const apiOrigin = process.env.API_ORIGIN ?? "http://localhost:3101";
const webOrigin = process.env.WEB_ORIGIN ?? "http://localhost:3100";
const adminUsername = env("RELATIONS_E2E_ADMIN_USERNAME");
const adminPassword = env("RELATIONS_E2E_ADMIN_PASSWORD");
const editUsername = env("RELATIONS_E2E_EDIT_USERNAME");
const userPassword = env("RELATIONS_E2E_USER_PASSWORD");
const sourceTableName = env("RELATIONS_E2E_SOURCE_TABLE_NAME");
const targetTableName = env("RELATIONS_E2E_TARGET_TABLE_NAME");

interface TableDto { id: string; primaryFieldId: string; }
interface RecordDto { id: string; version: number; data: Record<string, unknown>; relationDisplay?: Record<string, { accessible: boolean; values: Array<{ recordId: string; label: string; isDeleted: boolean }> }>; }

async function login(page: Page, username: string, password: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("用户名").fill(username);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: /登录/ }).click();
  await expect(page).not.toHaveURL(/\/login$/);
}

async function contextPage(browser: Browser, username: string, password: string) {
  const context = await browser.newContext({ baseURL: webOrigin, permissions: ["clipboard-read", "clipboard-write"] });
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  await login(page, username, password);
  return { context, page };
}

async function json<T>(response: Awaited<ReturnType<APIRequestContext["get"]>>): Promise<T> {
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<T>;
}

function recordRow(page: Page, recordId: string) {
  return page.locator(`[data-record-id="${recordId}"]`);
}

function recordCell(page: Page, recordId: string, fieldIndex: number) {
  return recordRow(page, recordId).locator(".grid-data-cell-inner").nth(fieldIndex);
}

function fieldIndex(fields: Array<{ id: string }>, fieldId: string): number {
  const index = fields.findIndex((field) => field.id === fieldId);
  if (index < 0) throw new Error(`Missing field ${fieldId}`);
  return index;
}

test("Relations relation picker, permissions, history, search, clipboard, and delete guard", async ({ browser }) => {
  test.setTimeout(180_000);
  const contexts: BrowserContext[] = [];
  const admin = await contextPage(browser, adminUsername, adminPassword);
  contexts.push(admin.context);
  try {
    const users = await json<Array<{ id: string; username: string }>>(
      await admin.context.request.get(`${apiOrigin}/api/users`),
    );
    const editUserId = users.find((user) => user.username === editUsername)?.id;
    expect(editUserId).toBeTruthy();

    const target = await json<TableDto>(await admin.context.request.post(`${apiOrigin}/api/tables`, { data: { name: targetTableName } }));
    const source = await json<TableDto>(await admin.context.request.post(`${apiOrigin}/api/tables`, { data: { name: sourceTableName } }));

    await admin.page.goto("/admin/tables");
    await admin.page.locator(".schema-table-item").filter({ hasText: sourceTableName }).click();
    const createRelation = async (name: string, multiple: boolean): Promise<void> => {
      await admin.page.getByRole("button", { name: /新增字段/ }).click();
      const dialog = admin.page.getByRole("dialog", { name: "新增字段" });
      await dialog.getByLabel("字段名称").fill(name);
      await dialog.getByRole("combobox", { name: "字段类型" }).click();
      await admin.page.locator(".ant-select-dropdown:visible").getByText("关联记录", { exact: true }).click();
      await dialog.getByRole("combobox", { name: "关联目标数据表" }).click();
      await admin.page.locator(".ant-select-dropdown:visible").getByText(targetTableName, { exact: true }).click();
      if (multiple) await dialog.getByLabel("关联模式").check();
      const createResponse = admin.page.waitForResponse((response) =>
        response.request().method() === "POST"
        && response.url().includes(`/api/tables/${source.id}/fields`),
      );
      await dialog.getByRole("button", { name: "创建字段" }).click();
      expect((await createResponse).ok()).toBe(true);
      await expect(admin.page.getByText("字段已创建").last()).toBeVisible();
    };
    await createRelation("单关联", false);
    await createRelation("多关联", true);

    const sourceFields = await json<Array<{ id: string; name: string }>>(
      await admin.context.request.get(`${apiOrigin}/api/tables/${source.id}/fields`),
    );
    const singleFieldId = sourceFields.find((field) => field.name === "单关联")!.id;
    const multiFieldId = sourceFields.find((field) => field.name === "多关联")!.id;
    const singleIndex = fieldIndex(sourceFields, singleFieldId);
    const multiIndex = fieldIndex(sourceFields, multiFieldId);
    const targets: Record<string, RecordDto> = {};
    for (const label of ["Alpha", "Beta", "Gamma"]) {
      targets[label] = await json<RecordDto>(await admin.context.request.post(`${apiOrigin}/api/tables/${target.id}/records`, { data: { data: { [target.primaryFieldId]: label } } }));
    }
    const sourceRecord = await json<RecordDto>(await admin.context.request.post(`${apiOrigin}/api/tables/${source.id}/records`, { data: { data: { [source.primaryFieldId]: "Source One" } } }));
    const secondSource = await json<RecordDto>(await admin.context.request.post(`${apiOrigin}/api/tables/${source.id}/records`, { data: { data: { [source.primaryFieldId]: "Source Two" } } }));
    await json(await admin.context.request.put(`${apiOrigin}/api/users/${editUserId}/permissions`, { data: { permissions: [
      { tableId: source.id, permission: "edit" },
      { tableId: target.id, permission: "view" },
    ] } }));

    const edit = await contextPage(browser, editUsername, userPassword);
    contexts.push(edit.context);
    const visibleTables = await json<Array<{ id: string }>>(
      await edit.context.request.get(`${apiOrigin}/api/tables`),
    );
    expect(visibleTables.map((table) => table.id)).toEqual(expect.arrayContaining([source.id, target.id]));
    await edit.page.goto(`/tables/${source.id}`);
    const singleCell = recordCell(edit.page, sourceRecord.id, singleIndex);
    await expect(singleCell).toBeVisible();
    await expect(singleCell).toHaveClass(/editable/);
    await singleCell.click();
    await edit.page.getByRole("grid").press("Enter");
    const singlePicker = edit.page.getByRole("combobox", { name: "编辑单关联" });
    await expect(singlePicker).toBeVisible();
    await singlePicker.fill("Alpha");
    await edit.page.locator(".ant-select-dropdown:visible .ant-select-item-option").filter({ hasText: "Alpha" }).click();
    await expect(recordCell(edit.page, sourceRecord.id, singleIndex)).toContainText("Alpha");

    await recordCell(edit.page, sourceRecord.id, multiIndex).click();
    await edit.page.getByRole("grid").press("Enter");
    const multiPicker = edit.page.getByRole("combobox", { name: "编辑多关联" });
    await expect(multiPicker).toBeVisible();
    await multiPicker.fill("Beta");
    await edit.page.locator(".ant-select-dropdown:visible .ant-select-item-option").filter({ hasText: "Beta" }).click();
    await recordCell(edit.page, sourceRecord.id, multiIndex).click();
    await edit.page.getByRole("grid").press("Enter");
    await edit.page.getByRole("combobox", { name: "编辑多关联" }).fill("Gamma");
    await edit.page.locator(".ant-select-dropdown:visible .ant-select-item-option").filter({ hasText: "Gamma" }).click();
    await expect(recordCell(edit.page, sourceRecord.id, multiIndex)).toContainText("Beta");
    await expect(recordCell(edit.page, sourceRecord.id, multiIndex)).toContainText("Gamma");

    const relationRecord = await json<RecordDto>(await edit.context.request.get(`${apiOrigin}/api/records/${sourceRecord.id}`));
    expect(relationRecord.data[singleFieldId]).toBe(targets.Alpha!.id);
    expect(relationRecord.data[multiFieldId]).toEqual([targets.Beta!.id, targets.Gamma!.id]);

    await recordCell(edit.page, sourceRecord.id, singleIndex).click();
    await edit.page.getByRole("grid").press("Meta+C");
    await recordCell(edit.page, secondSource.id, singleIndex).click();
    await edit.page.getByRole("grid").press("Meta+V");
    await expect(recordCell(edit.page, secondSource.id, singleIndex)).toContainText("Alpha");

    await edit.page.getByLabel("搜索当前表").fill("Alpha");
    await expect(recordRow(edit.page, sourceRecord.id)).toBeVisible();
    await expect(recordRow(edit.page, secondSource.id)).toBeVisible();

    await json(await admin.context.request.put(`${apiOrigin}/api/users/${editUserId}/permissions`, { data: { permissions: [{ tableId: source.id, permission: "edit" }] } }));
    await edit.page.reload();
    await expect(recordCell(edit.page, sourceRecord.id, singleIndex)).toContainText("无权查看");
    await recordCell(edit.page, sourceRecord.id, singleIndex).dblclick();
    await expect(edit.page.getByRole("combobox", { name: "编辑单关联" })).toHaveCount(0);
    const forbidden = await edit.context.request.patch(`${apiOrigin}/api/records/${sourceRecord.id}/cells/${singleFieldId}`, { data: { version: relationRecord.version, value: targets.Beta!.id } });
    expect(forbidden.status()).toBe(403);
    await edit.page.getByLabel("搜索当前表").fill("Alpha");
    await expect(recordRow(edit.page, sourceRecord.id)).toHaveCount(0);

    await json(await admin.context.request.put(`${apiOrigin}/api/users/${editUserId}/permissions`, { data: { permissions: [
      { tableId: source.id, permission: "edit" },
      { tableId: target.id, permission: "view" },
    ] } }));
    await edit.page.reload();
    await expect(recordCell(edit.page, sourceRecord.id, singleIndex)).toContainText("Alpha");

    const alpha = await json<RecordDto>(await admin.context.request.get(`${apiOrigin}/api/records/${targets.Alpha!.id}`));
    await json(await admin.context.request.delete(`${apiOrigin}/api/records/${alpha.id}?version=${alpha.version}`));
    await edit.page.reload();
    await expect(recordCell(edit.page, sourceRecord.id, singleIndex)).toContainText("已删除记录：Alpha");
    const picker = await edit.context.request.get(`${apiOrigin}/api/fields/${singleFieldId}/relation-options?search=Alpha`);
    expect((await picker.json()).items).toHaveLength(0);

    const blockedDelete = await admin.context.request.delete(`${apiOrigin}/api/tables/${target.id}`);
    expect(blockedDelete.status()).toBe(409);
    expect((await blockedDelete.json()).code).toBe("TABLE_IN_USE");
    await json(await admin.context.request.delete(`${apiOrigin}/api/fields/${singleFieldId}`));
    await json(await admin.context.request.delete(`${apiOrigin}/api/fields/${multiFieldId}`));
    await json(await admin.context.request.delete(`${apiOrigin}/api/tables/${target.id}`));
  } finally {
    await Promise.allSettled(contexts.map((context) => context.close()));
  }
});
