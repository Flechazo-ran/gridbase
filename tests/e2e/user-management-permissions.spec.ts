import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { guardBrowserConsole } from "./console-guard";

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing User administration E2E environment: ${name}`);
  return value;
}

const adminUsername = requiredEnvironment("ADMIN_E2E_ADMIN_USERNAME");
const adminPassword = requiredEnvironment("ADMIN_E2E_ADMIN_PASSWORD");
const usernameBase = requiredEnvironment("ADMIN_E2E_CREATED_USERNAME");
let username = usernameBase;
const displayName = requiredEnvironment("ADMIN_E2E_CREATED_DISPLAY_NAME");
const updatedDisplayName = requiredEnvironment("ADMIN_E2E_UPDATED_DISPLAY_NAME");
const changedPassword = requiredEnvironment("ADMIN_E2E_CHANGED_PASSWORD");
let defaultPassword = `${username}@itest`;
const tableA = requiredEnvironment("ADMIN_E2E_TABLE_A_NAME");
const tableB = requiredEnvironment("ADMIN_E2E_TABLE_B_NAME");
const apiOrigin = process.env.API_ORIGIN ?? "http://localhost:3101";

async function login(page: Page, loginUsername: string, password: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("用户名").fill(loginUsername);
  await page.getByLabel("密码", { exact: true }).fill(password);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const loginResponse = page.waitForResponse((response) =>
      response.url().includes("/api/auth/login"),
    );
    await page.getByRole("button", { name: /登录/ }).click();
    if ((await loginResponse).status() !== 429) return;
    await page.waitForTimeout(1_100);
  }
}

async function loginAdmin(page: Page): Promise<void> {
  await login(page, adminUsername, adminPassword);
  await expect(page).toHaveURL(/(?:\/|\/tables\/[0-9a-f-]+)$/);
}

async function userRow(page: Page) {
  const search = page.getByRole("textbox", { name: "搜索用户" });
  await search.fill(username);
  await page.getByRole("button", { name: "执行搜索" }).click();
  const row = page.getByRole("row").filter({ hasText: username }).first();
  await expect(row).toBeVisible();
  return row;
}

async function selectTablePermission(page: Page, tableName: string, label: string): Promise<void> {
  const select = page.getByRole("row").filter({ hasText: tableName })
    .getByRole("combobox", { name: `${tableName} 权限` });
  await select.click();
  const listId = await select.getAttribute("aria-controls");
  expect(listId).toBeTruthy();
  await page.locator(`[id="${listId}"]`)
    .locator("xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' ant-select-dropdown ')]")
    .getByText(label, { exact: true })
    .click();
}

async function openPermissionUser(page: Page): Promise<void> {
  await page.goto("/admin/permissions");
  const picker = page.getByRole("combobox", { name: "选择权限用户" });
  await picker.click();
  await picker.fill(username);
  await page
    .locator(".ant-select-dropdown:visible .ant-select-item-option")
    .filter({ hasText: username })
    .click();
  await expect(page.getByText(tableA)).toBeVisible();
}

async function createLoggedInUserContext(
  browserContext: BrowserContext,
  password: string,
): Promise<Page> {
  const page = await browserContext.newPage();
  await login(page, username, password);
  await expect(page).toHaveURL(/(?:\/|\/tables\/[0-9a-f-]+)$/);
  return page;
}

test.describe.serial("User administration administrator user and permission lifecycle", () => {
  test.beforeAll((_, testInfo) => {
    username = testInfo.retry === 0 ? usernameBase : `${usernameBase}_retry${testInfo.retry}`;
    defaultPassword = `${username}@itest`;
  });

  test("A: administrator creates a normal user", async ({ page }) => {
    const expectCleanConsole = guardBrowserConsole(page);
    await loginAdmin(page);
    await page.goto("/admin/users");
    await expect(page.getByRole("heading", { name: "用户管理" })).toBeVisible();
    await page.getByRole("button", { name: /新增用户/ }).click();
    const dialog = page.getByRole("dialog", { name: "新增用户" });
    await dialog.getByLabel("用户名").fill(username);
    await dialog.getByLabel("姓名/显示名称").fill(displayName);
    await dialog.getByRole("button", { name: "创建用户" }).click();
    await expect(page.getByText(`用户已创建，默认密码为 ${defaultPassword}`)).toBeVisible();
    await userRow(page);
    await page.goto("/admin/tables");
    await expect(page.getByRole("heading", { name: "数据表管理" })).toBeVisible();
    expectCleanConsole();
  });

  test("B: new user enters directly, sees no admin entry, and can change their password", async ({ page }) => {
    await login(page, username, defaultPassword);
    await expect(page).toHaveURL(/\/$/);
    await expect(page).not.toHaveURL(/\/change-password$/);
    await expect(page.getByText(displayName)).toBeVisible();
    await expect(page.getByRole("link", { name: "用户管理" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "权限管理" })).toHaveCount(0);
    await page.getByRole("button", { name: /当前账户/ }).click();
    await page.getByRole("menuitem", { name: /修改密码/ }).click();
    const dialog = page.getByRole("dialog", { name: "修改密码" });
    await dialog.getByLabel("当前密码", { exact: true }).fill(defaultPassword);
    await dialog.getByLabel("新密码", { exact: true }).fill(changedPassword);
    await dialog.getByLabel("确认新密码").fill(changedPassword);
    await dialog.getByRole("button", { name: "保存新密码" }).click();
    await expect(page).toHaveURL(/\/login$/);
  });

  test("C: normal user is blocked by both admin UI and API", async ({ page }) => {
    await login(page, username, changedPassword);
    await expect(page).toHaveURL(/\/$/);
    await page.goto("/admin/users");
    await expect(page.getByText("无管理员权限")).toBeVisible();
    const response = await page.request.get(`${apiOrigin}/api/users`);
    expect(response.status()).toBe(403);
    expect((await response.json()).code).toBe("FORBIDDEN");
  });

  test("D: administrator updates the user's display name", async ({ page }) => {
    await loginAdmin(page);
    await page.goto("/admin/users");
    const row = await userRow(page);
    await row.getByRole("button", { name: /编辑/ }).click();
    const dialog = page.getByRole("dialog", { name: "编辑用户" });
    await dialog.getByLabel("显示名称").fill(updatedDisplayName);
    await dialog.getByRole("button", { name: /保\s*存/ }).click();
    await expect(page.getByText(updatedDisplayName)).toBeVisible();
  });

  test("E: permission view/edit values survive save and reload", async ({ page }) => {
    await loginAdmin(page);
    await openPermissionUser(page);
    await selectTablePermission(page, tableA, "查看");
    await selectTablePermission(page, tableB, "编辑");
    await page.getByRole("button", { name: /保存权限/ }).click();
    await expect(page.getByText("权限配置已保存")).toBeVisible();
    await page.reload();
    await openPermissionUser(page);
    await expect(page.getByRole("row").filter({ hasText: tableA }).getByText("查看", { exact: true })).toBeVisible();
    await expect(page.getByRole("row").filter({ hasText: tableB }).getByText("编辑", { exact: true })).toBeVisible();
  });

  test("F: clearing a grant leaves the table unauthorized after reload", async ({ page }) => {
    await loginAdmin(page);
    await openPermissionUser(page);
    const row = page.getByRole("row").filter({ hasText: tableA });
    await row.hover();
    await row.locator(".ant-select-clear").click();
    await page.getByRole("button", { name: /保存权限/ }).click();
    await expect(page.getByText("权限配置已保存")).toBeVisible();
    await page.reload();
    await openPermissionUser(page);
    await expect(page.getByRole("row").filter({ hasText: tableA }).getByText("未授权", { exact: true })).toBeVisible();
  });

  test("G: disabling a logged-in user invalidates the session", async ({ browser }) => {
    const userContext = await browser.newContext();
    const adminContext = await browser.newContext();
    try {
      const userPage = await createLoggedInUserContext(userContext, changedPassword);
      const adminPage = await adminContext.newPage();
      await loginAdmin(adminPage);
      await adminPage.goto("/admin/users");
      const row = await userRow(adminPage);
      await row.getByRole("button", { name: /禁用/ }).click();
      const disableResponse = adminPage.waitForResponse(
        (response) =>
          response.url().includes(`/api/users/`) &&
          response.request().method() === "PATCH",
      );
      await adminPage.getByRole("button", { name: "确认禁用" }).click();
      expect((await disableResponse).status()).toBe(200);
      await expect(adminPage.getByText("用户已禁用")).toBeVisible();
      await expect(row.getByText("禁用", { exact: true })).toBeVisible();

      const response = await userContext.request.get(`${apiOrigin}/api/auth/me`);
      expect(response.status()).toBe(401);
      await userPage.reload();
      await expect(userPage).toHaveURL(/\/login$/);
    } finally {
      await userContext.close();
      await adminContext.close();
    }
  });

  test("H: password reset revokes the old session and restores username@itest", async ({ browser }) => {
    const adminContext = await browser.newContext();
    const userContext = await browser.newContext();
    try {
      const adminPage = await adminContext.newPage();
      await loginAdmin(adminPage);
      await adminPage.goto("/admin/users");
      let row = await userRow(adminPage);
      await row.getByRole("button", { name: /启用/ }).click();
      const enableResponse = adminPage.waitForResponse(
        (response) =>
          response.url().includes(`/api/users/`) &&
          response.request().method() === "PATCH",
      );
      await adminPage.getByRole("button", { name: "确认启用" }).click();
      expect((await enableResponse).status()).toBe(200);
      await expect(adminPage.getByText("用户已启用")).toBeVisible();
      await expect(row.getByText("启用", { exact: true })).toBeVisible();

      const userPage = await createLoggedInUserContext(userContext, changedPassword);
      row = await userRow(adminPage);
      await row.getByRole("button", { name: `重置 ${updatedDisplayName} 密码` }).click();
      const dialog = adminPage.getByRole("dialog", { name: new RegExp("重置密码") });
      await dialog.getByRole("button", { name: "确认重置" }).click();
      await expect(adminPage.getByText(`密码已恢复为 ${defaultPassword}，原登录会话已失效`)).toBeVisible();

      expect((await userContext.request.get(`${apiOrigin}/api/auth/me`)).status()).toBe(401);
      await userPage.waitForTimeout(1_100);
      const oldPasswordLogin = await userContext.request.post(
        `${apiOrigin}/api/auth/login`,
        { data: { username, password: changedPassword } },
      );
      expect(oldPasswordLogin.status()).toBe(401);
      expect((await oldPasswordLogin.json()).code).toBe("INVALID_CREDENTIALS");
      await login(userPage, username, defaultPassword);
      await expect(userPage).toHaveURL(/(?:\/|\/tables\/[0-9a-f-]+(?:\?view=[0-9a-f-]+)?)$/);
      await expect(userPage).not.toHaveURL(/\/change-password$/);
    } finally {
      await adminContext.close();
      await userContext.close();
    }
  });

  test("I: administrator logs out", async ({ page }) => {
    await loginAdmin(page);
    await page.goto("/admin/users");
    await page.getByRole("button", { name: /当前账户/ }).click();
    await page.getByRole("menuitem", { name: /退出登录/ }).click();
    await expect(page).toHaveURL(/\/login$/);
  });
});
