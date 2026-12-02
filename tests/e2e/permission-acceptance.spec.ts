import { expect, test, type Page } from "@playwright/test";

import { guardBrowserConsole } from "./console-guard";

test.setTimeout(120_000);

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing Permission acceptance browser environment: ${name}`);
  return value;
}

const apiOrigin = process.env.TEST_E2E_API_ORIGIN ?? process.env.API_ORIGIN ?? "http://localhost:3101";
const username = required("PERMISSIONS_E2E_USER_USERNAME");
const password = required("PERMISSIONS_E2E_USER_PASSWORD");
const tableAName = required("PERMISSIONS_E2E_TABLE_A_NAME");

async function login(page: Page, loginUsername: string, loginPassword: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("用户名").fill(loginUsername);
  await page.getByLabel("密码", { exact: true }).fill(loginPassword);
  const response = page.waitForResponse((candidate) => candidate.url().includes("/api/auth/login"));
  await page.getByRole("button", { name: /登录/ }).click();
  expect((await response).status()).toBe(200);
}

async function selectUser(page: Page): Promise<void> {
  const picker = page.getByRole("combobox", { name: "选择权限用户" });
  await picker.click();
  await picker.fill(username);
  await page.locator(".ant-select-dropdown:visible .ant-select-item-option")
    .filter({ hasText: username })
    .click();
  await expect(page.getByText(tableAName)).toBeVisible();
}

async function selectPermission(page: Page, label: string): Promise<void> {
  const row = page.getByRole("row").filter({ hasText: tableAName }).first();
  const select = row.getByRole("combobox", { name: `${tableAName} 权限` });
  await row.locator(".ant-select").click();
  const listId = await select.getAttribute("aria-controls");
  expect(listId).toBeTruthy();
  await page.locator(`[id="${listId}"]`)
    .locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' ant-select-dropdown ')]")
    .getByText(label, { exact: true })
    .click();
}

test("admin permission save persists through refresh and ordinary user follows EDIT access", async ({ browser }) => {
  const adminContext = await browser.newContext();
  const userContext = await browser.newContext();
  const adminPage = await adminContext.newPage();
  const userPage = await userContext.newPage();
  const adminCleanConsole = guardBrowserConsole(adminPage);
  const userCleanConsole = guardBrowserConsole(userPage);
  try {
    await login(adminPage, "admin", "admin");
    await adminPage.goto("/admin/permissions");
    await expect(adminPage.getByRole("heading", { name: "权限管理" })).toBeVisible();
    await selectUser(adminPage);
    await expect(adminPage.getByRole("row").filter({ hasText: tableAName }).getByText("查看", { exact: true })).toBeVisible();
    await selectPermission(adminPage, "编辑");
    await adminPage.getByRole("button", { name: /保存权限/ }).click();
    await expect(adminPage.getByText("权限配置已保存")).toBeVisible();
    await adminPage.reload();
    await selectUser(adminPage);
    await expect(adminPage.getByRole("row").filter({ hasText: tableAName }).getByText("编辑", { exact: true })).toBeVisible();

    const tablesResponse = await adminPage.request.get(`${apiOrigin}/api/tables`);
    expect(tablesResponse.status()).toBe(200);
    const tables = await tablesResponse.json() as Array<{ id: string; name: string; primaryFieldId: string }>;
    const tableA = tables.find((table) => table.name === tableAName);
    expect(tableA).toBeTruthy();
    const recordsResponse = await adminPage.request.get(`${apiOrigin}/api/tables/${tableA!.id}/records`);
    expect(recordsResponse.status()).toBe(200);
    const records = await recordsResponse.json() as { items: Array<{ id: string }> };
    const record = records.items[0];
    if (!record) throw new Error("Permission acceptance browser fixture record was not returned");

    await login(userPage, username, password);
    await userPage.goto(`/tables/${tableA!.id}`);
    await expect(userPage.getByRole("heading", { name: tableAName })).toBeVisible();
    const cell = userPage.locator(`[data-cell-id="${record.id}:${tableA!.primaryFieldId}"]`);
    await expect(cell).toBeVisible();
    await cell.dblclick();
    const editor = userPage.getByRole("textbox", { name: "编辑名称" });
    await expect(editor).toBeVisible();
    await editor.fill("permissions-browser-edited");
    const updateResponse = userPage.waitForResponse((response) =>
      response.url().includes(`/api/records/${record.id}`) && response.request().method() === "PATCH",
    );
    await editor.press("Enter");
    expect((await updateResponse).status()).toBe(200);
    const updated = await userPage.request.get(`${apiOrigin}/api/records/${record.id}`);
    expect(updated.status()).toBe(200);
    expect((await updated.json()).data[tableA!.primaryFieldId]).toBe("permissions-browser-edited");

    await userPage.goto("/admin/permissions");
    await expect(userPage.getByText("无管理员权限")).toBeVisible();
    const denied = await userPage.request.get(
      `${apiOrigin}/api/users/00000000-0000-4000-8000-000000000000/permissions`,
    );
    expect(denied.status()).toBe(403);

    await adminPage.goto("/admin/permissions");
    await selectUser(adminPage);
    await selectPermission(adminPage, "查看");
    await adminPage.getByRole("button", { name: /保存权限/ }).click();
    await expect(adminPage.getByText("权限配置已保存")).toBeVisible();
    adminCleanConsole();
    userCleanConsole();
  } finally {
    await adminContext.close().catch(() => undefined);
    await userContext.close().catch(() => undefined);
  }
});
