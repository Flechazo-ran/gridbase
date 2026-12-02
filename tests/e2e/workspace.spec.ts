import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing Data grid E2E environment: ${name}`);
  return value;
}

const apiOrigin = process.env.API_ORIGIN ?? "http://localhost:3101";
const webOrigin = process.env.WEB_ORIGIN ?? "http://localhost:3100";
const adminUsername = env("GRID_E2E_ADMIN_USERNAME");
const adminPassword = env("GRID_E2E_ADMIN_PASSWORD");
const viewUsername = env("GRID_E2E_VIEW_USERNAME");
const editUsername = env("GRID_E2E_EDIT_USERNAME");
const manageUsername = env("GRID_E2E_MANAGE_USERNAME");
const userPassword = env("GRID_E2E_USER_PASSWORD");
const tableName = env("GRID_E2E_TABLE_NAME");
const noneTableName = env("GRID_E2E_NONE_TABLE_NAME");

interface Identified {
  id: string;
}

interface RecordDto extends Identified {
  data: Record<string, unknown>;
  version: number;
}

interface FieldIds {
  name: string;
  number: string;
  currency: string;
  date: string;
  checkbox: string;
  single: string;
  multi: string;
}

async function login(page: Page, username: string, password: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("用户名").fill(username);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: /登录/ }).click();
  await expect(page).not.toHaveURL(/\/login$/);
}

async function contextPage(
  browser: Browser,
  username: string,
  password: string,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    baseURL: webOrigin,
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await login(page, username, password);
  return { context, page };
}

async function json<T>(response: Awaited<ReturnType<APIRequestContext["get"]>>): Promise<T> {
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<T>;
}

async function createField(
  request: APIRequestContext,
  tableId: string,
  name: string,
  fieldType: string,
  config: Record<string, unknown> = {},
): Promise<Identified> {
  return json<Identified>(
    await request.post(`${apiOrigin}/api/tables/${tableId}/fields`, {
      data: { name, fieldType, config },
    }),
  );
}

async function createRecord(
  request: APIRequestContext,
  tableId: string,
  data: Record<string, unknown>,
): Promise<RecordDto> {
  return json<RecordDto>(
    await request.post(`${apiOrigin}/api/tables/${tableId}/records`, { data: { data } }),
  );
}

function row(page: Page, recordId: string) {
  return page.locator(`[data-record-id="${recordId}"]`);
}

function cell(page: Page, recordId: string, fieldIndex: number) {
  return row(page, recordId).locator(".grid-data-cell-inner").nth(fieldIndex);
}

async function paste(page: Page, target: ReturnType<typeof cell>, value: string): Promise<void> {
  await target.click();
  await page.evaluate(
    async (text) =>
      (navigator as unknown as { clipboard: { writeText(value: string): Promise<void> } })
        .clipboard.writeText(text),
    value,
  );
  await page.getByRole("grid").press("Meta+V");
}

test("Data grid virtualized workspace lifecycle", async ({ browser }) => {
  test.setTimeout(180_000);
  const contexts: BrowserContext[] = [];
  const admin = await contextPage(browser, adminUsername, adminPassword);
  contexts.push(admin.context);

  try {
    const users = await json<Array<{ id: string; username: string }>>(
      await admin.context.request.get(`${apiOrigin}/api/users`),
    );
    const userId = (username: string): string => {
      const user = users.find((candidate) => candidate.username === username);
      if (!user) throw new Error(`Missing Data grid user ${username}`);
      return user.id;
    };

    const table = await json<{ id: string; primaryFieldId: string }>(
      await admin.context.request.post(`${apiOrigin}/api/tables`, {
        data: { name: tableName, description: "Data grid Grid E2E" },
      }),
    );
    await json<Identified>(
      await admin.context.request.post(`${apiOrigin}/api/tables`, {
        data: { name: noneTableName },
      }),
    );

    const fields: FieldIds = {
      name: table.primaryFieldId,
      number: (await createField(admin.context.request, table.id, "数量", "number", { precision: 0 })).id,
      currency: (
        await createField(admin.context.request, table.id, "金额测试", "currency", {
          currency: "CNY",
          precision: 2,
        })
      ).id,
      date: (
        await createField(admin.context.request, table.id, "日期测试", "date", {
          includeTime: false,
          format: "YYYY/MM/DD",
        })
      ).id,
      checkbox: (await createField(admin.context.request, table.id, "启用", "checkbox")).id,
      single: (await createField(admin.context.request, table.id, "状态", "single_select")).id,
      multi: (await createField(admin.context.request, table.id, "标签", "multi_select")).id,
    };

    const pending = await json<Identified>(
      await admin.context.request.post(`${apiOrigin}/api/fields/${fields.single}/options`, {
        data: { label: "待处理", color: "gold" },
      }),
    );
    await json<Identified>(
      await admin.context.request.post(`${apiOrigin}/api/fields/${fields.single}/options`, {
        data: { label: "处理中", color: "blue" },
      }),
    );
    const old = await json<Identified>(
      await admin.context.request.post(`${apiOrigin}/api/fields/${fields.single}/options`, {
        data: { label: "旧状态" },
      }),
    );
    const tagA = await json<Identified>(
      await admin.context.request.post(`${apiOrigin}/api/fields/${fields.multi}/options`, {
        data: { label: "标签 A", color: "green" },
      }),
    );
    const tagB = await json<Identified>(
      await admin.context.request.post(`${apiOrigin}/api/fields/${fields.multi}/options`, {
        data: { label: "标签 B", color: "blue" },
      }),
    );

    for (const [username, permission] of [
      [viewUsername, "view"],
      [editUsername, "edit"],
      [manageUsername, "manage"],
    ] as const) {
      await json(
        await admin.context.request.put(
          `${apiOrigin}/api/users/${userId(username)}/permissions`,
          { data: { permissions: [{ tableId: table.id, permission }] } },
        ),
      );
    }

    const recordA = await createRecord(admin.context.request, table.id, {
      [fields.name]: "Row A",
      [fields.number]: 1,
      [fields.currency]: 1234.5,
      [fields.date]: "2026-08-08",
      [fields.checkbox]: false,
      [fields.single]: pending.id,
      [fields.multi]: [tagA.id, tagB.id],
    });
    const recordB = await createRecord(admin.context.request, table.id, {
      [fields.name]: "Row B",
      [fields.number]: 2,
      [fields.currency]: 80,
      [fields.date]: "2026-08-09",
      [fields.checkbox]: true,
      [fields.single]: pending.id,
      [fields.multi]: [tagB.id],
    });
    const historyRecord = await createRecord(admin.context.request, table.id, {
      [fields.name]: "History Row",
      [fields.number]: 3,
      [fields.single]: old.id,
    });
    await json(
      await admin.context.request.delete(`${apiOrigin}/api/field-options/${old.id}`),
    );

    const view = await contextPage(browser, viewUsername, userPassword);
    const edit = await contextPage(browser, editUsername, userPassword);
    const manage = await contextPage(browser, manageUsername, userPassword);
    contexts.push(view.context, edit.context, manage.context);

    await expect(view.page).toHaveURL(new RegExp(`/tables/${table.id}(?:\\?view=[0-9a-f-]+)?$`));
    await expect(view.page.getByText("Data grid E2E 查看用户")).toBeVisible();
    await expect(view.page.getByLabel("数据表导航").getByText(tableName)).toBeVisible();
    await expect(view.page.getByText(noneTableName)).toHaveCount(0);
    await expect(view.page.getByRole("button", { name: /新增记录/ })).toBeDisabled();
    await expect(view.page.getByRole("button", { name: /^删除 / })).toHaveCount(0);
    await cell(view.page, recordA.id, 0).dblclick();
    await expect(view.page.getByLabel("编辑名称")).toHaveCount(0);

    await expect(edit.page).toHaveURL(
      new RegExp(`/tables/${table.id}(?:\\?view=[0-9a-f-]+)?$`),
    );
    await expect(edit.page.getByText("Data grid E2E 编辑用户")).toBeVisible();
    await expect(edit.page.getByRole("button", { name: /新增记录/ })).toBeEnabled();
    await expect(edit.page.getByRole("button", { name: /^删除 / })).toHaveCount(0);
    await expect(manage.page.getByRole("button", { name: /新增记录/ })).toBeEnabled();
    await expect(manage.page.getByText("Data grid E2E 管理用户")).toBeVisible();

    await expect(cell(edit.page, recordA.id, 1)).toHaveText("1");
    await expect(cell(edit.page, recordA.id, 2)).toContainText("1,234.50");
    await expect(cell(edit.page, recordA.id, 3)).toHaveText("2026/08/08");
    await expect(cell(edit.page, recordA.id, 5)).toContainText("待处理");
    await expect(cell(edit.page, recordA.id, 6)).toContainText("标签 A");
    await expect(cell(edit.page, recordA.id, 6)).toContainText("标签 B");

    await cell(edit.page, recordA.id, 0).click();
    await edit.page.getByRole("grid").press("Enter");
    await expect(edit.page.getByLabel("编辑名称")).toBeVisible({ timeout: 5_000 });
    await edit.page.getByLabel("编辑名称").fill("Edited A");
    await edit.page.getByLabel("编辑名称").press("Enter");
    await expect(cell(edit.page, recordA.id, 0)).toHaveText("Edited A");
    await edit.page.reload();
    await expect(cell(edit.page, recordA.id, 0)).toHaveText("Edited A");
    const afterTextEdit = await json<RecordDto>(
      await edit.context.request.get(`${apiOrigin}/api/records/${recordA.id}`),
    );
    expect(afterTextEdit.version).toBeGreaterThan(1);

    await cell(edit.page, recordA.id, 4).click();
    await expect(cell(edit.page, recordA.id, 4).getByRole("checkbox")).toBeChecked();
    await cell(edit.page, recordA.id, 5).click();
    await edit.page.getByRole("grid").press("Enter");
    await expect(edit.page.getByRole("combobox", { name: "编辑状态" })).toBeVisible({ timeout: 5_000 });
    await edit.page.locator(".ant-select-item-option").filter({ hasText: "处理中" }).click();
    await expect(cell(edit.page, recordA.id, 5)).toContainText("处理中");

    const pasteResponse = edit.page.waitForResponse(
      (response) => response.url().includes("/records/batch-write") && response.request().method() === "POST",
    );
    await paste(edit.page, cell(edit.page, recordA.id, 0), "Alpha\t10\nBeta\t20");
    expect((await pasteResponse).status()).toBe(200);
    await expect(cell(edit.page, recordA.id, 0)).toHaveText("Alpha");
    await expect(cell(edit.page, recordA.id, 1)).toHaveText("10");
    await expect(cell(edit.page, recordB.id, 0)).toHaveText("Beta");
    await expect(cell(edit.page, recordB.id, 1)).toHaveText("20");
    await edit.page.reload();
    await expect(cell(edit.page, recordB.id, 0)).toHaveText("Beta");

    const appendResponse = edit.page.waitForResponse(
      (response) => response.url().includes("/records/batch-write") && response.request().method() === "POST",
    );
    await paste(edit.page, cell(edit.page, historyRecord.id, 0), "History Updated\t30\nAppended\t40");
    expect((await appendResponse).status()).toBe(200);
    await expect(edit.page.getByText("4 条记录", { exact: true })).toBeVisible();
    const appendedList = await json<{ items: RecordDto[] }>(
      await edit.context.request.get(
        `${apiOrigin}/api/tables/${table.id}/records?search=Appended&limit=10&offset=0`,
      ),
    );
    expect(appendedList.items).toHaveLength(1);
    expect(appendedList.items[0]!.version).toBe(1);
    const appended = appendedList.items[0]!;

    await paste(edit.page, cell(edit.page, recordA.id, 0), "Atomic A\t50\nAtomic B\tnot-a-number");
    await expect(edit.page.getByText(/第 2 行.*数量.*不是有效的纯数字/)).toBeVisible();
    expect((await json<RecordDto>(await edit.context.request.get(`${apiOrigin}/api/records/${recordA.id}`))).data[fields.name]).toBe("Alpha");
    expect((await json<RecordDto>(await edit.context.request.get(`${apiOrigin}/api/records/${recordB.id}`))).data[fields.name]).toBe("Beta");

    const serverRecord = await json<RecordDto>(
      await edit.context.request.get(`${apiOrigin}/api/records/${recordA.id}`),
    );
    await json(
      await edit.context.request.patch(
        `${apiOrigin}/api/records/${recordA.id}/cells/${fields.name}`,
        { data: { version: serverRecord.version, value: "Server Latest" } },
      ),
    );
    await cell(edit.page, recordA.id, 0).click();
    await edit.page.getByRole("grid").press("Enter");
    await expect(edit.page.getByLabel("编辑名称")).toBeVisible({ timeout: 5_000 });
    await edit.page.getByLabel("编辑名称").fill("Client Stale");
    await edit.page.getByLabel("编辑名称").press("Enter");
    await expect(edit.page.getByText(/已被其他用户修改/)).toBeVisible();
    await edit.page.getByRole("button", { name: "加载最新" }).click();
    await expect(cell(edit.page, recordA.id, 0)).toHaveText("Server Latest");

    await expect(cell(edit.page, historyRecord.id, 5)).toContainText("已删除：旧状态");
    await cell(edit.page, historyRecord.id, 5).click();
    await edit.page.getByRole("grid").press("Enter");
    await expect(edit.page.getByRole("combobox", { name: "编辑状态" })).toBeVisible({ timeout: 5_000 });
    await expect(
      edit.page.locator(".ant-select-item-option").filter({ hasText: "旧状态" }),
    ).toHaveCount(0);
    await edit.page.getByRole("combobox", { name: "编辑状态" }).press("Escape");

    const searchInput = edit.page.getByLabel("搜索当前表");
    const searchResponse = edit.page.waitForResponse((response) => {
      if (
        response.request().method() !== "POST" ||
        !response.url().includes(`/api/tables/${table.id}/records/query`)
      ) {
        return false;
      }

      const payload = response.request().postDataJSON() as { search?: unknown };
      return payload.search === "处理中";
    });
    await searchInput.fill("处理中");
    expect((await searchResponse).status()).toBe(200);
    await expect(row(edit.page, recordA.id)).toBeVisible();
    await expect(row(edit.page, recordB.id)).toHaveCount(0);
    await paste(edit.page, cell(edit.page, recordA.id, 0), "Blocked A\nBlocked B");
    await expect(edit.page.getByText(/搜索状态下不能通过粘贴追加/)).toBeVisible();
    await searchInput.fill("");
    await expect(row(edit.page, recordB.id)).toBeVisible();

    await json(
      await admin.context.request.put(
        `${apiOrigin}/api/users/${userId(viewUsername)}/permissions`,
        { data: { permissions: [{ tableId: table.id, permission: "edit" }] } },
      ),
    );
    await view.page.reload();
    await expect(view.page.getByRole("button", { name: /新增记录/ })).toBeEnabled();
    await expect(view.page.getByRole("button", { name: /^删除 / })).toHaveCount(0);

    await manage.page.getByRole("button", { name: "刷新记录" }).click();
    await row(manage.page, recordB.id).getByRole("checkbox", { name: /^选择第/ }).check();
    await row(manage.page, appended.id).getByRole("checkbox", { name: /^选择第/ }).check();
    await manage.page.getByRole("button", { name: "删除 2" }).click();
    await expect(manage.page.locator(".ant-modal-confirm-btns")).toBeVisible();
    await manage.page.locator(".ant-modal-confirm-btns .ant-btn-primary").click();
    await expect(row(manage.page, recordB.id)).toHaveCount(0);
    await expect(row(manage.page, appended.id)).toHaveCount(0);

    const staleA = await createRecord(manage.context.request, table.id, { [fields.name]: "Stale Batch A" });
    const staleB = await createRecord(manage.context.request, table.id, { [fields.name]: "Stale Batch B" });
    await manage.page.getByRole("button", { name: "刷新记录" }).click();
    await expect(row(manage.page, staleA.id)).toBeVisible();
    await row(manage.page, staleA.id).getByRole("checkbox", { name: /^选择第/ }).check();
    await row(manage.page, staleB.id).getByRole("checkbox", { name: /^选择第/ }).check();
    await json(
      await manage.context.request.patch(`${apiOrigin}/api/records/${staleA.id}/cells/${fields.name}`, {
        data: { version: staleA.version, value: "Stale Batch A Updated" },
      }),
    );
    await manage.page.getByRole("button", { name: "删除 2" }).click();
    await expect(manage.page.locator(".ant-modal-confirm-btns")).toBeVisible();
    await manage.page.locator(".ant-modal-confirm-btns .ant-btn-primary").click();
    await expect(manage.page.getByText(/本次批量删除未执行/)).toBeVisible();
    expect((await manage.context.request.get(`${apiOrigin}/api/records/${staleA.id}`)).status()).toBe(200);
    expect((await manage.context.request.get(`${apiOrigin}/api/records/${staleB.id}`)).status()).toBe(200);
  } finally {
    await Promise.allSettled(contexts.map((context) => context.close()));
  }
});
