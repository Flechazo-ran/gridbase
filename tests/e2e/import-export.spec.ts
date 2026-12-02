import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Download,
  type Page,
} from "@playwright/test";

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing Import and export E2E environment: ${name}`);
  return value;
}

const apiOrigin = process.env.API_ORIGIN ?? "http://localhost:3101";
const webOrigin = process.env.WEB_ORIGIN ?? "http://localhost:3100";

interface IdResponse {
  id: string;
}

interface TableResponse extends IdResponse {
  primaryFieldId: string;
}

async function json<T>(response: Awaited<ReturnType<APIRequestContext["get"]>>): Promise<T> {
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<T>;
}

async function downloadBody(download: Download): Promise<Buffer> {
  const stream = await download.createReadStream();
  const chunks: Uint8Array[] = [];
  for await (const chunk of stream) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk as Uint8Array);
  }
  return Buffer.concat(chunks);
}

async function login(page: Page, username: string, password: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("用户名").fill(username);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: /登录/ }).click();
}

async function userPage(
  browser: Browser,
  username: string,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: webOrigin });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await login(page, username, `${username}@itest`);
  await expect(page).not.toHaveURL(/\/change-password$/);
  return { context, page };
}

async function uploadAndPreview(page: Page, file: { name: string; mimeType: string; buffer: Buffer }) {
  await page.getByRole("button", { name: /更多操作/ }).click();
  await page.getByRole("menuitem", { name: "导入数据" }).click();
  const dialog = page.getByRole("dialog", { name: "导入记录" });
  await dialog.locator('input[type="file"]').setInputFiles(file);
  await dialog.getByRole("button", { name: "读取文件" }).click();
  await expect(dialog.getByRole("columnheader", { name: "Header" })).toBeVisible();
  return dialog;
}

async function validateAndCommit(
  page: Page,
  dialog: ReturnType<Page["getByRole"]>,
  expectedRows: number,
): Promise<void> {
  await dialog.getByRole("button", { name: "校验数据" }).click();
  await expect(dialog.getByText("数据校验通过")).toBeVisible();
  await dialog.getByRole("button", { name: new RegExp(`确认导入 ${expectedRows} 条`) }).click();
  await expect(page.getByText("导入只会新增记录，不会更新已有记录。")).toBeVisible();
  await page.getByRole("button", { name: "确认导入", exact: true }).click();
  await expect(dialog.locator(".ant-result-title")).toHaveText(`已导入 ${expectedRows} 条记录`);
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
}

test("Import and export Excel/CSV import and export lifecycle", async ({ browser, page }) => {
  test.setTimeout(240_000);
  page.setDefaultTimeout(10_000);
  const adminUsername = env("IMPORT_EXPORT_E2E_ADMIN_USERNAME");
  const adminPassword = env("IMPORT_EXPORT_E2E_ADMIN_PASSWORD");
  const suffix = env("IMPORT_EXPORT_E2E_SUFFIX");
  const contexts: BrowserContext[] = [];
  await login(page, adminUsername, adminPassword);
  await expect(page).not.toHaveURL(/\/login$/);

  const admin = page.context().request;
  const createTable = async (name: string): Promise<TableResponse> => json<TableResponse>(
    await admin.post(`${apiOrigin}/api/tables`, { data: { name } }),
  );
  const createField = async (
    tableId: string,
    name: string,
    fieldType: string,
    config: Record<string, unknown> = {},
  ): Promise<IdResponse> => json<IdResponse>(
    await admin.post(`${apiOrigin}/api/tables/${tableId}/fields`, {
      data: { name, fieldType, config },
    }),
  );

  try {
    const target = await createTable(`Import and export E2E Target ${suffix}`);
    const alpha = await json<IdResponse>(await admin.post(`${apiOrigin}/api/tables/${target.id}/records`, {
      data: { data: { [target.primaryFieldId]: "Alpha" } },
    }));
    for (let index = 0; index < 2; index += 1) {
      await json(await admin.post(`${apiOrigin}/api/tables/${target.id}/records`, {
        data: { data: { [target.primaryFieldId]: "Duplicate" } },
      }));
    }

    const table = await createTable(`Import and export E2E Table ${suffix}`);
    const number = await createField(table.id, "数量", "number", { precision: 0 });
    const currency = await createField(table.id, "金额", "currency", { currency: "CNY", precision: 2 });
    const date = await createField(table.id, "日期", "date", { includeTime: false, format: "YYYY-MM-DD" });
    const checkbox = await createField(table.id, "有效", "checkbox");
    const select = await createField(table.id, "状态", "single_select");
    const multi = await createField(table.id, "标签", "multi_select");
    const relation = await createField(table.id, "关联", "relation", { targetTableId: target.id, multiple: false });
    const formula = await createField(table.id, "计算", "formula", {
      expression: `FIELD("${number.id}") * 2`,
      resultType: "number",
      precision: 0,
    });
    const pending = await json<IdResponse>(await admin.post(`${apiOrigin}/api/fields/${select.id}/options`, {
      data: { label: "待处理", color: "gold" },
    }));
    const red = await json<IdResponse>(await admin.post(`${apiOrigin}/api/fields/${multi.id}/options`, {
      data: { label: "红", color: "red" },
    }));
    const blue = await json<IdResponse>(await admin.post(`${apiOrigin}/api/fields/${multi.id}/options`, {
      data: { label: "蓝", color: "blue" },
    }));
    await json(await admin.post(`${apiOrigin}/api/tables/${table.id}/records`, {
      data: {
        data: {
          [table.primaryFieldId]: "=1+1",
          [number.id]: 7,
          [currency.id]: 12.5,
          [date.id]: "2026-08-10",
          [checkbox.id]: true,
          [select.id]: pending.id,
          [multi.id]: [red.id, blue.id],
          [relation.id]: alpha.id,
        },
      },
    }));

    const users: Array<IdResponse & { username: string; permission: "manage" | "edit" | "view" }> = [];
    for (const permission of ["manage", "edit", "view"] as const) {
      const username = `import_export_${permission}_${suffix}`;
      const created = await json<IdResponse>(await admin.post(`${apiOrigin}/api/users`, {
        data: {
          username,
          displayName: `Import and export ${permission}`,
        },
      }));
      await json(await admin.put(`${apiOrigin}/api/users/${created.id}/permissions`, {
        data: {
          permissions: permission === "manage"
            ? [{ tableId: table.id, permission }, { tableId: target.id, permission: "view" }]
            : [{ tableId: table.id, permission }],
        },
      }));
      users.push({ ...created, username, permission });
    }

    const manageUser = users.find((user) => user.permission === "manage")!;
    const editUser = users.find((user) => user.permission === "edit")!;
    const viewUser = users.find((user) => user.permission === "view")!;
    const manage = await userPage(browser, manageUser.username);
    const edit = await userPage(browser, editUser.username);
    const view = await userPage(browser, viewUser.username);
    contexts.push(manage.context, edit.context, view.context);

    await manage.page.goto(`/tables/${table.id}`);
    await expect(manage.page.getByRole("heading", { name: `Import and export E2E Table ${suffix}` })).toBeVisible();
    await manage.page.getByRole("button", { name: /更多操作/ }).click();
    await expect(manage.page.getByRole("menuitem", { name: "导出空模板" })).toBeVisible();
    await expect(manage.page.getByRole("menuitem", { name: "导入数据" })).toBeVisible();
    await manage.page.keyboard.press("Escape");
    await expect(manage.page.getByRole("button", { name: /导出/ })).toBeVisible();

    const xlsxFixture = await manage.context.request.post(`${apiOrigin}/api/tables/${table.id}/exports`, {
      data: { format: "xlsx", scope: "table" },
    });
    expect(xlsxFixture.status()).toBe(200);
    const xlsxDialog = await uploadAndPreview(manage.page, {
      name: "roundtrip.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer: await xlsxFixture.body(),
    });
    await expect(xlsxDialog.getByRole("combobox", { name: "工作表" })).toBeVisible();
    const formulaMapping = xlsxDialog.getByRole("combobox", { name: `来源列 9 目标字段` });
    await formulaMapping.click();
    await expect(manage.page.getByText("计算（不可导入）")).toBeVisible();
    await manage.page.keyboard.press("Escape");
    await validateAndCommit(manage.page, xlsxDialog, 1);

    const csvDialog = await uploadAndPreview(manage.page, {
      name: "records.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("名称,数量,金额,日期,有效,状态,标签,关联\r\nCSV 记录,8,9.50,2026-08-11,是,待处理,红;蓝,Alpha\r\n"),
    });
    await expect(csvDialog.getByRole("combobox", { name: "CSV 编码" })).toBeVisible();
    await validateAndCommit(manage.page, csvDialog, 1);

    const gb18030Dialog = await uploadAndPreview(manage.page, {
      name: "gb18030.csv",
      mimeType: "text/csv",
      buffer: Buffer.from([
        0xc3, 0xfb, 0xb3, 0xc6, 0x2c, 0xca, 0xfd, 0xc1, 0xbf, 0x0d, 0x0a,
        0xb9, 0xfa, 0xb1, 0xea, 0x2c, 0x33, 0x0d, 0x0a,
      ]),
    });
    await expect(gb18030Dialog.locator(
      '.ant-select:has(input[aria-label="CSV 编码"]) .ant-select-selection-item',
    )).toHaveText("GB18030");
    await validateAndCommit(manage.page, gb18030Dialog, 1);

    const beforeInvalid = await json<{ total: number }>(
      await manage.context.request.get(`${apiOrigin}/api/tables/${table.id}/records?limit=1&offset=0`),
    );
    const invalidDialog = await uploadAndPreview(manage.page, {
      name: "invalid.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("名称,数量\r\n合法行,20\r\n错误行,not-a-number\r\n"),
    });
    await invalidDialog.getByRole("button", { name: "校验数据" }).click();
    await expect(invalidDialog.getByText("数值格式不合法")).toBeVisible();
    await expect(invalidDialog.getByRole("button", { name: /确认导入/ })).toBeDisabled();
    await invalidDialog.getByRole("button", { name: "Close" }).click();
    await expect(invalidDialog).toBeHidden();
    const afterInvalid = await json<{ total: number }>(
      await manage.context.request.get(`${apiOrigin}/api/tables/${table.id}/records?limit=1&offset=0`),
    );
    expect(afterInvalid.total).toBe(beforeInvalid.total);

    const ambiguousDialog = await uploadAndPreview(manage.page, {
      name: "ambiguous.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("名称,关联\r\n歧义行,Duplicate\r\n"),
    });
    await ambiguousDialog.getByRole("button", { name: "校验数据" }).click();
    await expect(ambiguousDialog.getByText("关联记录匹配不唯一")).toBeVisible();
    await expect(ambiguousDialog.getByRole("button", { name: /确认导入/ })).toBeDisabled();
    await ambiguousDialog.getByRole("button", { name: "Close" }).click();
    await expect(ambiguousDialog).toBeHidden();

    await manage.page.locator("main").getByRole("button", { name: /导出$/ }).click();
    let exportDialog = manage.page.getByRole("dialog", { name: "导出记录" });
    await exportDialog.getByText("CSV (.csv)", { exact: true }).click();
    const csvResponsePromise = manage.page.waitForResponse((response) =>
      response.request().method() === "POST" && response.url().includes(`/api/tables/${table.id}/exports`));
    const csvDownloadPromise = manage.page.waitForEvent("download");
    await exportDialog.getByRole("button", { name: /导\s*出/ }).click();
    const csvResponse = await csvResponsePromise;
    const csvDownload = await csvDownloadPromise;
    expect(csvResponse.status()).toBe(200);
    expect(csvDownload.suggestedFilename()).toMatch(/\.csv$/);
    const csvBody = await downloadBody(csvDownload);
    expect(csvBody.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    expect(csvBody.toString("utf8")).toContain("'=1+1");
    await expect(exportDialog).toBeHidden();

    await manage.page.locator("main").getByRole("button", { name: /导出$/ }).click();
    exportDialog = manage.page.getByRole("dialog", { name: "导出记录" });
    await exportDialog.getByText("Excel (.xlsx)", { exact: true }).click();
    const xlsxResponsePromise = manage.page.waitForResponse((response) =>
      response.request().method() === "POST" && response.url().includes(`/api/tables/${table.id}/exports`));
    const xlsxDownloadPromise = manage.page.waitForEvent("download");
    await exportDialog.getByRole("button", { name: /导\s*出/ }).click();
    const xlsxResponse = await xlsxResponsePromise;
    const xlsxDownload = await xlsxDownloadPromise;
    expect(xlsxResponse.status()).toBe(200);
    expect(xlsxDownload.suggestedFilename()).toMatch(/\.xlsx$/);
    expect((await downloadBody(xlsxDownload)).subarray(0, 2).toString("ascii")).toBe("PK");
    await expect(exportDialog).toBeHidden();

    for (const limited of [edit, view]) {
      await limited.page.goto(`/tables/${table.id}`);
      if (limited === edit) {
        await limited.page.getByRole("button", { name: /更多操作/ }).click();
        await expect(limited.page.getByRole("menuitem", { name: "导入数据" })).toBeVisible();
        await expect(limited.page.getByRole("menuitem", { name: "导出空模板" })).toBeVisible();
        await limited.page.keyboard.press("Escape");
      } else {
        await expect(limited.page.getByRole("button", { name: /更多操作/ })).toHaveCount(0);
      }
      await expect(limited.page.getByRole("button", { name: /导出/ })).toHaveCount(0);
      const deniedImport = await limited.context.request.post(`${apiOrigin}/api/tables/${table.id}/imports/preview`, {
        multipart: {
          file: { name: "denied.csv", mimeType: "text/csv", buffer: Buffer.from("名称\r\nDenied\r\n") },
        },
      });
      expect(deniedImport.status()).toBe(limited === edit ? 200 : 403);
      const deniedExport = await limited.context.request.post(`${apiOrigin}/api/tables/${table.id}/exports`, {
        data: { format: "csv", scope: "table" },
      });
      expect(deniedExport.status()).toBe(403);
    }

    const ownedPreview = await manage.context.request.post(`${apiOrigin}/api/tables/${table.id}/imports/preview`, {
      multipart: {
        file: { name: "owned.csv", mimeType: "text/csv", buffer: Buffer.from("名称\r\nOwned\r\n") },
      },
    });
    expect(ownedPreview.status()).toBe(200);
    const importSessionId = ((await ownedPreview.json()) as { importSessionId: string }).importSessionId;
    const crossUser = await admin.post(`${apiOrigin}/api/tables/${table.id}/imports/${importSessionId}/validate`, {
      data: { headerRow: 1, mappings: [{ sourceColumnIndex: 0, targetFieldId: table.primaryFieldId }] },
    });
    expect(crossUser.status()).toBe(403);
    expect(((await crossUser.json()) as { code: string }).code).toBe("IMPORT_SESSION_FORBIDDEN");
    expect((await manage.context.request.delete(
      `${apiOrigin}/api/tables/${table.id}/imports/${importSessionId}`,
    )).status()).toBe(200);

    expect(formula.id).toBeTruthy();
  } finally {
    await Promise.allSettled(contexts.map((context) => context.close()));
  }
});
