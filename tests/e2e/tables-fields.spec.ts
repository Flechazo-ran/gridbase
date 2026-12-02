import { expect, test, type Page } from "@playwright/test";

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing Tables and fields E2E environment: ${name}`);
  return value;
}

const adminUsername = requiredEnvironment("TABLES_FIELDS_E2E_ADMIN_USERNAME");
const adminPassword = requiredEnvironment("TABLES_FIELDS_E2E_ADMIN_PASSWORD");
const usernameBase = requiredEnvironment("TABLES_FIELDS_E2E_USERNAME");
const displayName = requiredEnvironment("TABLES_FIELDS_E2E_DISPLAY_NAME");
const tableNameBase = requiredEnvironment("TABLES_FIELDS_E2E_TABLE_NAME");
const apiOrigin = process.env.API_ORIGIN ?? "http://localhost:3101";

async function login(page: Page, loginUsername: string, password: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("用户名").fill(loginUsername);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: /登录/ }).click();
}

function fieldRow(page: Page, name: string) {
  return page
    .locator(".schema-field-pane")
    .getByRole("row")
    .filter({ hasText: name })
    .first();
}

function tableItem(page: Page, name: string) {
  return page.locator(".schema-table-item").filter({ hasText: name }).first();
}

async function createField(page: Page, name: string, typeLabel: string): Promise<void> {
  await page.getByRole("button", { name: /新增字段/ }).click();
  const dialog = page.getByRole("dialog", { name: "新增字段" });
  await dialog.getByLabel("字段名称").fill(name);
  await dialog.locator(".ant-select-selector").click();
  await page
    .locator(".ant-select-dropdown:visible")
    .getByText(typeLabel, { exact: true })
    .click();

  if (typeLabel === "数字") {
    await dialog.getByRole("spinbutton", { name: "小数位数" }).fill("2");
  } else if (typeLabel === "金额") {
    await dialog.getByLabel("货币代码").fill("CNY");
    await dialog.getByRole("spinbutton", { name: "小数位数" }).fill("2");
  }

  await dialog.getByRole("button", { name: "创建字段" }).click();
  await expect(page.getByText("字段已创建").last()).toBeVisible();
  await expect(fieldRow(page, name)).toBeVisible();
}

async function selectPermissionUser(page: Page, username: string, tableName: string): Promise<void> {
  await page.goto("/admin/permissions");
  const picker = page.getByRole("combobox", { name: "选择权限用户" });
  await picker.click();
  await picker.fill(username);
  await page
    .locator(".ant-select-dropdown:visible .ant-select-item-option")
    .filter({ hasText: username })
    .click();
  await expect(page.getByRole("row").filter({ hasText: tableName })).toBeVisible();
}

test("Tables and fields dynamic table and basic field lifecycle", async ({ browser }) => {
  test.setTimeout(120_000);
  const attemptId = `${Date.now().toString(36)}-${test.info().retry}`;
  const username = `${usernameBase}_${attemptId}`;
  const tableName = `${tableNameBase} ${attemptId}`;
  const adminContext = await browser.newContext();
  const userContext = await browser.newContext();
  try {
    const adminPage = await adminContext.newPage();
    const userPage = await userContext.newPage();

    await test.step("A: admin creates a table with the default primary field", async () => {
      await login(adminPage, adminUsername, adminPassword);
      await expect(adminPage).toHaveURL(/(?:\/|\/tables\/[0-9a-f-]+)$/);
      await adminPage.goto("/admin/tables");
      await expect(adminPage.getByRole("heading", { name: "数据表管理" })).toBeVisible();
      await adminPage.getByRole("button", { name: /新增数据表/ }).click();
      const dialog = adminPage.getByRole("dialog", { name: "新增数据表" });
      await dialog.getByLabel("表名称").fill(tableName);
      await dialog.getByLabel("描述").fill("Tables and fields E2E 结构验证");
      await dialog.getByRole("button", { name: "创建数据表" }).click();
      await expect(adminPage.getByText("数据表已创建")).toBeVisible();
      await expect(tableItem(adminPage, tableName)).toBeVisible();
      const primaryRow = fieldRow(adminPage, "名称");
      await expect(primaryRow.getByText("主字段")).toBeVisible();
      await expect(primaryRow.getByRole("button", { name: "删除字段 名称" })).toBeDisabled();
    });

    await test.step("B: admin creates all representative basic field metadata", async () => {
      for (const [name, type] of [
        ["备注", "多行文本"],
        ["数量", "数字"],
        ["金额测试", "金额"],
        ["日期测试", "日期"],
        ["启用", "复选框"],
        ["状态", "单选"],
        ["标签", "多选"],
      ] as const) {
        await createField(adminPage, name, type);
      }
    });

    await test.step("C: admin creates and reorders select options", async () => {
      await fieldRow(adminPage, "状态").getByRole("button", { name: "管理 状态 选项" }).click();
      const dialog = adminPage.getByRole("dialog", { name: "选项管理：状态" });
      for (const label of ["待处理", "处理中", "已完成"]) {
        await dialog.getByLabel("选项名称").fill(label);
        await dialog.getByRole("button", { name: "新增选项" }).click();
        await expect(dialog.getByText(label, { exact: true })).toBeVisible();
      }
      await dialog.getByRole("button", { name: "上移选项 已完成" }).click();
      await expect(adminPage.getByText("选项顺序已更新")).toBeVisible();
      const optionRows = dialog.locator("tbody tr");
      await expect(optionRows.nth(0)).toContainText("待处理");
      await expect(optionRows.nth(1)).toContainText("已完成");
      await expect(optionRows.nth(2)).toContainText("处理中");
      await adminPage.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
    });

    await test.step("D: admin changes the primary field", async () => {
      await createField(adminPage, "编号", "单行文本");
      await fieldRow(adminPage, "编号")
        .getByRole("button", { name: "设 编号 为主字段" })
        .click();
      await expect(adminPage.getByText("主字段已更新")).toBeVisible();
      await expect(fieldRow(adminPage, "编号").getByText("主字段")).toBeVisible();
      await expect(fieldRow(adminPage, "名称").getByText("主字段")).toHaveCount(0);
    });

    await test.step("E: admin soft-deletes the former primary field", async () => {
      await fieldRow(adminPage, "名称")
        .getByRole("button", { name: "删除字段 名称" })
        .click();
      await adminPage.getByRole("button", { name: "确认删除" }).click();
      await expect(adminPage.getByText("字段已删除")).toBeVisible();
      await expect(fieldRow(adminPage, "名称")).toHaveCount(0);
    });

    await test.step("F: view permission enables reads but never structure writes", async () => {
      await adminPage.goto("/admin/users");
      await adminPage.getByRole("button", { name: /新增用户/ }).click();
      const userDialog = adminPage.getByRole("dialog", { name: "新增用户" });
      await userDialog.getByLabel("用户名").fill(username);
      await userDialog.getByLabel("姓名/显示名称").fill(displayName);
      await userDialog.getByRole("button", { name: "创建用户" }).click();
      await expect(adminPage.getByRole("cell", { name: username, exact: true })).toBeVisible();

      await selectPermissionUser(adminPage, username, tableName);
      const permissionRow = adminPage.getByRole("row").filter({ hasText: tableName });
      const permissionSelect = permissionRow.getByRole("combobox", { name: `${tableName} 权限` });
      await expect(permissionSelect).toHaveAttribute("aria-expanded", "false");
      await permissionSelect.click();
      await adminPage.locator(".ant-select-dropdown:visible").getByText("查看", { exact: true }).click();
      await adminPage.getByRole("button", { name: /保存权限/ }).click();
      await expect(adminPage.getByText("权限配置已保存")).toBeVisible();

      await login(userPage, username, `${username}@itest`);
      await expect(userPage).toHaveURL(/\/tables\/[0-9a-f-]+(?:\?view=[0-9a-f-]+)?$/);

      const tablesResponse = await userContext.request.get(`${apiOrigin}/api/tables`);
      expect(tablesResponse.status()).toBe(200);
      const tables = (await tablesResponse.json()) as Array<{ id: string; name: string }>;
      const table = tables.find((candidate) => candidate.name === tableName);
      expect(table).toBeDefined();

      const fieldsResponse = await userContext.request.get(
        `${apiOrigin}/api/tables/${table!.id}/fields`,
      );
      expect(fieldsResponse.status()).toBe(200);
      const fields = (await fieldsResponse.json()) as Array<{ name: string }>;
      expect(fields.map((field) => field.name)).toEqual(
        expect.arrayContaining(["编号", "备注", "数量", "金额测试", "日期测试", "启用", "状态", "标签"]),
      );

      const writeResponse = await userContext.request.post(
        `${apiOrigin}/api/tables/${table!.id}/fields`,
        { data: { name: "未授权字段", fieldType: "text", config: {} } },
      );
      expect(writeResponse.status()).toBe(403);
      expect((await writeResponse.json()).code).toBe("FORBIDDEN");
      await userPage.goto("/admin/tables");
      await expect(userPage.getByText("无管理员权限")).toBeVisible();
    });

    await test.step("G: removing permission immediately hides the table", async () => {
      await selectPermissionUser(adminPage, username, tableName);
      const permissionRow = adminPage.getByRole("row").filter({ hasText: tableName });
      await permissionRow.hover();
      await permissionRow.locator(".ant-select-clear").click();
      await adminPage.getByRole("button", { name: /保存权限/ }).click();
      await expect(adminPage.getByText("权限配置已保存")).toBeVisible();

      const response = await userContext.request.get(`${apiOrigin}/api/tables`);
      expect(response.status()).toBe(200);
      const tables = (await response.json()) as Array<{ name: string }>;
      expect(tables.some((table) => table.name === tableName)).toBe(false);
    });

    await test.step("H: admin soft-deletes the table", async () => {
      await adminPage.goto("/admin/tables");
      const item = tableItem(adminPage, tableName);
      await expect(item).toBeVisible();
      await item.getByRole("button", { name: `删除数据表 ${tableName}` }).click();
      await adminPage.getByRole("button", { name: "确认删除" }).click();
      await expect(adminPage.getByText("数据表已删除")).toBeVisible();
      await expect(tableItem(adminPage, tableName)).toHaveCount(0);
    });
  } finally {
    await Promise.allSettled([adminContext.close(), userContext.close()]);
  }
});
