import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const apiOrigin = process.env.TEST_E2E_API_ORIGIN ?? process.env.API_ORIGIN ?? "http://localhost:3101";
const adminUsername = process.env.TRASH_AUDIT_E2E_ADMIN_USERNAME!;
const adminPassword = process.env.TRASH_AUDIT_E2E_ADMIN_PASSWORD!;
const normalUsername = process.env.AUTH_E2E_NORMAL_USERNAME!;
const normalPassword = process.env.AUTH_E2E_NORMAL_PASSWORD!;

interface TableDto { id: string; name: string; primaryFieldId: string }
interface FieldDto { id: string; name: string; fieldType: string }
interface RecordDto { id: string; version: number; data: Record<string, unknown> }

async function login(page: Page, username: string, password: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("用户名").fill(username);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: /登录/ }).click();
  await expect(page).not.toHaveURL(/\/login$/);
}

async function json<T>(response: Awaited<ReturnType<APIRequestContext["get"]>>): Promise<T> {
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<T>;
}

async function createTable(api: APIRequestContext, name: string): Promise<TableDto> {
  return json<TableDto>(await api.post(`${apiOrigin}/api/tables`, { data: { name } }));
}

async function createField(api: APIRequestContext, tableId: string, data: Record<string, unknown>): Promise<FieldDto> {
  return json<FieldDto>(await api.post(`${apiOrigin}/api/tables/${tableId}/fields`, { data }));
}

async function createRecord(api: APIRequestContext, tableId: string, data: Record<string, unknown>): Promise<RecordDto> {
  return json<RecordDto>(await api.post(`${apiOrigin}/api/tables/${tableId}/records`, { data: { data } }));
}

async function softDeleteRecord(api: APIRequestContext, record: RecordDto): Promise<void> {
  expect((await api.delete(`${apiOrigin}/api/records/${record.id}?version=${record.version}`)).status()).toBe(200);
}

async function confirmPurge(page: Page, name: string): Promise<void> {
  await page.getByRole("button", { name: new RegExp(`永久删除 .*${name}`) }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("此操作不可恢复")).toBeVisible();
  await dialog.getByLabel("永久删除确认文本").fill("PERMANENT_DELETE");
  await dialog.getByRole("button", { name: "永久删除", exact: true }).click();
}

test.describe("Trash and audit Trash and Audit administration", () => {
  test("admin restores and purges a Record, and Audit survives", async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    await login(page, adminUsername, adminPassword);
    const api = context.request;
    const suffix = Date.now();
    const table = await createTable(api, `Trash and audit E2E Record ${suffix}`);
    const record = await createRecord(api, table.id, { [table.primaryFieldId]: `trash_audit-record-${suffix}` });

    await softDeleteRecord(api, record);
    await page.goto("/admin/trash");
    await expect(page.getByText(`trash_audit-record-${suffix}`, { exact: true })).toBeVisible();
    await page.getByRole("button", { name: new RegExp(`恢复 .*trash_audit-record-${suffix}`) }).click();
    await page.locator(".ant-modal-footer").getByRole("button", { name: /恢.*复/ }).click();
    await page.reload();
    await expect(page.getByText(`trash_audit-record-${suffix}`, { exact: true })).toHaveCount(0);
    expect((await api.get(`${apiOrigin}/api/records/${record.id}`)).status()).toBe(200);

    const active = await json<RecordDto>(await api.get(`${apiOrigin}/api/records/${record.id}`));
    await softDeleteRecord(api, active);
    await page.reload();
    await expect(page.getByText(`trash_audit-record-${suffix}`, { exact: true })).toBeVisible();
    await page.getByRole("button", { name: new RegExp(`永久删除 .*trash_audit-record-${suffix}`) }).click();
    const purgeDialog = page.getByRole("dialog");
    await expect(purgeDialog.getByText("此操作不可恢复")).toBeVisible();
    await expect(purgeDialog.getByRole("button", { name: "永久删除", exact: true })).toBeDisabled();
    await purgeDialog.getByLabel("永久删除确认文本").fill("PERMANENT_DELETE");
    await purgeDialog.getByRole("button", { name: "永久删除", exact: true }).click();
    await expect(page.getByText(`trash_audit-record-${suffix}`, { exact: true })).toHaveCount(0);
    expect((await api.get(`${apiOrigin}/api/records/${record.id}`)).status()).toBe(404);

    await page.goto("/admin/audit-logs");
    await page.getByLabel("搜索审计").fill(`trash_audit-record-${suffix}`);
    await expect(page.getByText("RESOURCE_PURGED", { exact: true })).toBeVisible();
    await page.getByText("RESOURCE_PURGED", { exact: true }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(page.getByText("Before", { exact: true })).toBeVisible();
    await expect(page.getByText("After", { exact: true })).toBeVisible();
    await context.close();
  });

  test("rejects unique restore conflict without overwriting the active Record", async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    await login(page, adminUsername, adminPassword);
    const api = context.request;
    const suffix = Date.now();
    const table = await createTable(api, `Trash and audit E2E Unique ${suffix}`);
    const unique = await createField(api, table.id, { name: `Code ${suffix}`, fieldType: "text", uniqueValue: true });
    const first = await createRecord(api, table.id, { [table.primaryFieldId]: "first", [unique.id]: `UNIQUE-${suffix}` });
    await softDeleteRecord(api, first);
    const second = await createRecord(api, table.id, { [table.primaryFieldId]: "second", [unique.id]: `UNIQUE-${suffix}` });
    await page.goto("/admin/trash");
    await page.getByLabel("搜索回收资源").fill("first");
    await expect(page.getByText("first", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: /恢复 .*first/ }).click();
    await page.locator(".ant-modal-footer").getByRole("button", { name: /恢.*复/ }).click();
    await expect(page.getByText("唯一值", { exact: false })).toBeVisible();
    expect((await api.get(`${apiOrigin}/api/records/${second.id}`)).status()).toBe(200);
    const trashAfterConflict = await json<{ items: Array<{ id: string }> }>(await api.get(`${apiOrigin}/api/admin/trash?resourceType=record&search=first`));
    expect(trashAfterConflict.items.some((item) => item.id === first.id)).toBe(true);
    await context.close();
  });

  test("restores Table, Field, View, and Attachment through the Trash UI", async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    await login(page, adminUsername, adminPassword);
    const api = context.request;
    const suffix = Date.now();
    const table = await createTable(api, `Trash and audit E2E Schema ${suffix}`);
    const field = await createField(api, table.id, { name: `Trash and audit Field ${suffix}`, fieldType: "text" });
    const view = await json<{ id: string }>(await api.post(`${apiOrigin}/api/tables/${table.id}/views`, { data: { name: `Trash and audit View ${suffix}`, filters: [{ fieldId: field.id, operator: "contains", value: "keep" }] } }));
    const record = await createRecord(api, table.id, { [table.primaryFieldId]: `attachment-owner-${suffix}` });
    const attachmentField = await createField(api, table.id, { name: `Trash and audit Files ${suffix}`, fieldType: "attachment", config: { multiple: true, maxFiles: 2 } });
    const upload = await api.post(`${apiOrigin}/api/records/${record.id}/fields/${attachmentField.id}/attachments`, { multipart: { version: "1", files: { name: `trash_audit-${suffix}.txt`, mimeType: "text/plain", buffer: Buffer.from("trash_audit attachment") } } });
    expect(upload.status()).toBe(200);
    const attachmentId = ((await upload.json()) as { attachments: Record<string, Array<{ id: string }>> }).attachments[attachmentField.id]![0]!.id;
    await (await api.delete(`${apiOrigin}/api/records/${record.id}/fields/${attachmentField.id}/attachments/${attachmentId}?version=2`)).status();
    await (await api.delete(`${apiOrigin}/api/views/${view.id}`)).status();
    expect((await api.delete(`${apiOrigin}/api/fields/${field.id}`)).status()).toBe(200);
    await (await api.delete(`${apiOrigin}/api/tables/${table.id}`)).status();

    await page.goto("/admin/trash");
    for (const name of [`${table.name}`, `Trash and audit Field ${suffix}`, `Trash and audit View ${suffix}`, `trash_audit-${suffix}.txt`]) await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
    await page.getByRole("tab", { name: "数据表" }).click();
    await page.getByRole("button", { name: new RegExp(`恢复 .*${table.name}`) }).click();
    await page.locator(".ant-modal-footer").getByRole("button", { name: /恢.*复/ }).click();
    await expect(page.getByText("数据表已恢复", { exact: true })).toBeVisible();
    expect((await api.get(`${apiOrigin}/api/admin/trash?resourceType=table&search=${encodeURIComponent(table.name)}`)).status()).toBe(200);
    await page.getByRole("tab", { name: "字段" }).click();
    await page.getByRole("button", { name: new RegExp(`恢复 .*Trash and audit Field ${suffix}`) }).click();
    await page.locator(".ant-modal-footer").getByRole("button", { name: /恢.*复/ }).click();
    await page.getByRole("tab", { name: "视图" }).click();
    await page.getByRole("button", { name: new RegExp(`恢复 .*Trash and audit View ${suffix}`) }).click();
    await page.locator(".ant-modal-footer").getByRole("button", { name: /恢.*复/ }).click();
    await page.getByRole("tab", { name: "附件" }).click();
    await page.getByRole("button", { name: new RegExp(`恢复 .*trash_audit-${suffix}\\.txt`) }).click();
    await page.locator(".ant-modal-footer").getByRole("button", { name: /恢.*复/ }).click();
    await expect(page.getByText("附件已恢复", { exact: true })).toBeVisible();
    await page.reload();
    await page.getByRole("tab", { name: "附件" }).click();
    await expect(page.getByText(`trash_audit-${suffix}.txt`, { exact: true })).toHaveCount(0);

    const activeRecord = await json<RecordDto>(await api.get(`${apiOrigin}/api/records/${record.id}`));
    expect((await api.delete(`${apiOrigin}/api/records/${record.id}/fields/${attachmentField.id}/attachments/${attachmentId}?version=${activeRecord.version}`)).status()).toBe(200);
    await page.reload();
    await page.getByRole("tab", { name: "附件" }).click();
    await expect(page.getByText(`trash_audit-${suffix}.txt`, { exact: true })).toBeVisible();
    await confirmPurge(page, `trash_audit-${suffix}\\.txt`);
    await expect(page.getByText(`trash_audit-${suffix}.txt`, { exact: true })).toHaveCount(0);
    expect((await api.get(`${apiOrigin}/api/attachments/${attachmentId}/download`)).status()).toBe(404);
    await context.close();
  });

  test("keeps Trash and Audit admin-only", async ({ browser }) => {
    const adminContext = await browser.newContext();
    const adminPage = await adminContext.newPage();
    await login(adminPage, adminUsername, adminPassword);
    const normalContext = await browser.newContext();
    const normalPage = await normalContext.newPage();
    await login(normalPage, normalUsername, normalPassword);
    expect((await normalContext.request.get(`${apiOrigin}/api/admin/trash`)).status()).toBe(403);
    expect((await normalContext.request.get(`${apiOrigin}/api/admin/audit-logs`)).status()).toBe(403);
    await adminPage.goto("/admin/audit-logs");
    await expect(adminPage.getByRole("heading", { name: "审计日志" })).toBeVisible();
    await Promise.all([adminContext.close(), normalContext.close()]);
  });

  test("blocks target Record purge while a source Relation uses it", async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    await login(page, adminUsername, adminPassword);
    const api = context.request;
    const suffix = Date.now();
    const targetTable = await createTable(api, `Trash and audit E2E Relation Target ${suffix}`);
    const sourceTable = await createTable(api, `Trash and audit E2E Relation Source ${suffix}`);
    const relation = await createField(api, sourceTable.id, { name: `Targets ${suffix}`, fieldType: "relation", config: { targetTableId: targetTable.id, multiple: true } });
    const target = await createRecord(api, targetTable.id, { [targetTable.primaryFieldId]: `relation-target-${suffix}` });
    const source = await createRecord(api, sourceTable.id, { [sourceTable.primaryFieldId]: `relation-source-${suffix}`, [relation.id]: [target.id] });
    await softDeleteRecord(api, target);

    await page.goto("/admin/trash");
    await page.getByRole("tab", { name: "记录" }).click();
    await page.getByLabel("搜索回收资源").fill(`relation-target-${suffix}`);
    await expect(page.getByText(`relation-target-${suffix}`, { exact: true })).toBeVisible();
    await page.getByRole("button", { name: new RegExp(`永久删除 .*relation-target-${suffix}`) }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("永久删除确认文本").fill("PERMANENT_DELETE");
    await dialog.getByRole("button", { name: "永久删除", exact: true }).click();
    await expect(page.getByText("永久删除被阻止", { exact: false })).toBeVisible();
    const sourceBefore = await json<RecordDto>(await api.get(`${apiOrigin}/api/records/${source.id}`));
    expect(sourceBefore.version).toBe(1);

    const unlinked = await api.patch(`${apiOrigin}/api/records/${source.id}`, { data: { version: sourceBefore.version, data: { [relation.id]: [] } } });
    expect(unlinked.status()).toBe(200);
    await page.reload();
    await page.getByRole("tab", { name: "记录" }).click();
    await page.getByLabel("搜索回收资源").fill(`relation-target-${suffix}`);
    await confirmPurge(page, `relation-target-${suffix}`);
    await expect(page.getByText(`relation-target-${suffix}`, { exact: true })).toHaveCount(0);
    await context.close();
  });

  test("blocks Table purge while Records remain and never cascades them", async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    await login(page, adminUsername, adminPassword);
    const api = context.request;
    const suffix = Date.now();
    const table = await createTable(api, `Trash and audit E2E Table Guard ${suffix}`);
    const record = await createRecord(api, table.id, { [table.primaryFieldId]: `table-guard-record-${suffix}` });
    await softDeleteRecord(api, record);
    expect((await api.delete(`${apiOrigin}/api/tables/${table.id}`)).status()).toBe(200);

    await page.goto("/admin/trash");
    await page.getByRole("tab", { name: "数据表" }).click();
    await page.getByLabel("搜索回收资源").fill(`Trash and audit E2E Table Guard ${suffix}`);
    await expect(page.getByText(`Trash and audit E2E Table Guard ${suffix}`, { exact: true }).first()).toBeVisible();
    await page.getByRole("button", { name: new RegExp(`永久删除 .*Trash and audit E2E Table Guard ${suffix}`) }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("永久删除确认文本").fill("PERMANENT_DELETE");
    await dialog.getByRole("button", { name: "永久删除", exact: true }).click();
    await expect(page.getByText("永久删除被阻止", { exact: false })).toBeVisible();
    const recordTrash = await json<{ items: Array<{ id: string }> }>(await api.get(`${apiOrigin}/api/admin/trash?resourceType=record&search=table-guard-record-${suffix}`));
    expect(recordTrash.items.some((item) => item.id === record.id)).toBe(true);

    await api.post(`${apiOrigin}/api/admin/trash/record/${record.id}/purge`, { data: { confirmation: "PERMANENT_DELETE" } });
    await page.reload();
    await page.getByRole("tab", { name: "数据表" }).click();
    await page.getByLabel("搜索回收资源").fill(`Trash and audit E2E Table Guard ${suffix}`);
    await confirmPurge(page, `Trash and audit E2E Table Guard ${suffix}`);
    await expect(page.getByText(`Trash and audit E2E Table Guard ${suffix}`, { exact: true })).toHaveCount(0);
    const recordAfterPurge = await api.get(`${apiOrigin}/api/records/${record.id}`);
    expect(recordAfterPurge.status()).toBe(404);
    await context.close();
  });
});
