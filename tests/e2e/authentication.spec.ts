import { expect, test, type Page } from "@playwright/test";

import { guardBrowserConsole } from "./console-guard";

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing Authentication E2E environment: ${name}`);
  }
  return value;
}

const normalUsername = requiredEnvironment("AUTH_E2E_NORMAL_USERNAME");
const normalPassword = requiredEnvironment("AUTH_E2E_NORMAL_PASSWORD");
const forcedUsername = requiredEnvironment("AUTH_E2E_FORCED_USERNAME");
const forcedPassword = requiredEnvironment("AUTH_E2E_FORCED_PASSWORD");
const changedPassword = requiredEnvironment("AUTH_E2E_CHANGED_PASSWORD");
const menuChangedPassword = `${changedPassword}-Menu`;
const apiOrigin = process.env.API_ORIGIN ?? "http://localhost:3101";

async function login(
  page: Page,
  username: string,
  password: string,
): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("用户名").fill(username);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: /登录/ }).click();
}

test("health and Swagger remain available", async ({ request }) => {
  expect((await request.get(`${apiOrigin}/api/health`)).status()).toBe(200);
  expect((await request.get(`${apiOrigin}/api/docs`)).status()).toBe(200);
});

test("unauthenticated home redirects to login", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { name: "登录" })).toBeVisible();
});

test("active user logs in and reaches the protected home", async ({ page }) => {
  await login(page, normalUsername, normalPassword);
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText("Authentication E2E 普通用户")).toBeVisible();
  await expect(page.getByText("GridBase")).toBeVisible();
});

test("a newly provisioned user enters the workspace without a forced password change", async ({ page }) => {
  await login(page, forcedUsername, forcedPassword);
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText("Authentication E2E 普通登录用户")).toBeVisible();
  await expect(page).not.toHaveURL(/\/change-password$/);
});

test("logout clears authentication and keeps home protected", async ({ page }) => {
  await login(page, normalUsername, normalPassword);
  await expect(page).toHaveURL(/\/$/);
  await page.getByRole("button", { name: /当前账户/ }).click();
  await page.getByRole("menuitem", { name: /退出登录/ }).click();
  await expect(page).toHaveURL(/\/login$/);

  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
});

test("current-user menu validates, changes the password, revokes the session, and requires login", async ({ page }) => {
  const expectCleanConsole = guardBrowserConsole(page);

  await login(page, normalUsername, normalPassword);
  await expect(page).toHaveURL(/\/$/);
  const account = page.getByRole("button", { name: /当前账户/ });
  await expect(account).toContainText("Authentication E2E 普通用户");
  await account.click();
  await expect(page.getByRole("menuitem", { name: /修改密码/ })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /退出登录/ })).toBeVisible();
  await page.getByRole("menuitem", { name: /修改密码/ }).click();

  const dialog = page.getByRole("dialog", { name: "修改密码" });
  await dialog.getByLabel("当前密码", { exact: true }).fill("wrong-current-password");
  await dialog.getByLabel("新密码", { exact: true }).fill(menuChangedPassword);
  await dialog.getByLabel("确认新密码", { exact: true }).fill(`${menuChangedPassword}-mismatch`);
  await dialog.getByRole("button", { name: "保存新密码" }).click();
  await expect(dialog.getByText("两次输入的新密码不一致")).toBeVisible();

  await dialog.getByLabel("确认新密码", { exact: true }).fill(menuChangedPassword);
  await dialog.getByRole("button", { name: "保存新密码" }).click();
  await expect(dialog.getByText("当前密码不正确")).toBeVisible();

  await dialog.getByLabel("当前密码", { exact: true }).fill(normalPassword);
  const changeResponse = page.waitForResponse((response) =>
    response.url().includes("/api/auth/change-password"),
  );
  await dialog.getByRole("button", { name: "保存新密码" }).click();
  expect((await changeResponse).status()).toBe(200);
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/login$/);
  expect((await page.request.get(`${apiOrigin}/api/auth/me`)).status()).toBe(401);
  await login(page, normalUsername, menuChangedPassword);
  await expect(page).toHaveURL(/\/$/);

  await account.click();
  await page.getByRole("menuitem", { name: /修改密码/ }).click();
  const restoreDialog = page.getByRole("dialog", { name: "修改密码" });
  await restoreDialog.getByLabel("当前密码", { exact: true }).fill(menuChangedPassword);
  await restoreDialog.getByLabel("新密码", { exact: true }).fill(normalPassword);
  await restoreDialog.getByLabel("确认新密码", { exact: true }).fill(normalPassword);
  await restoreDialog.getByRole("button", { name: "保存新密码" }).click();
  await expect(restoreDialog).toBeHidden();
  expectCleanConsole();
});
