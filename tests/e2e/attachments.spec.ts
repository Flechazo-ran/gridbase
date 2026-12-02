import { createHash, randomUUID } from "node:crypto";

import {
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
  type Browser,
  type BrowserContext,
  type Download,
  type Page,
} from "@playwright/test";

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing Attachments E2E environment: ${name}`);
  return value;
}

const apiOrigin = process.env.API_ORIGIN ?? "http://localhost:3101";
const webOrigin = process.env.WEB_ORIGIN ?? "http://localhost:3100";
const PDF = Buffer.concat([Buffer.from("%PDF-1.7\n", "ascii"), Buffer.alloc(4096, 0x20)]);
const PNG = Buffer.concat([
  Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"),
  Buffer.alloc(4096),
]);

interface IdResponse {
  id: string;
}

interface TableResponse extends IdResponse {
  primaryFieldId: string;
}

interface AttachmentValue {
  id: string;
  name: string;
  size: number;
  position: number;
  available: boolean;
}

interface RecordResponse extends IdResponse {
  version: number;
  data: Record<string, unknown>;
}

interface FieldResponse extends IdResponse {
  name: string;
  fieldType: string;
}

interface ViewResponse extends IdResponse {
  name: string;
}

async function json<T>(response: APIResponse): Promise<T> {
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<T>;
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
  page.setDefaultTimeout(12_000);
  await login(page, username, `${username}@itest`);
  await expect(page).not.toHaveURL(/\/change-password$/);
  return { context, page };
}

async function uploadOne(
  requestContext: APIRequestContext,
  recordId: string,
  fieldId: string,
  version: number,
  file: { name: string; mimeType: string; buffer: Buffer },
): Promise<APIResponse> {
  return requestContext.post(`${apiOrigin}/api/records/${recordId}/fields/${fieldId}/attachments`, {
    multipart: {
      version: String(version),
      files: file,
    },
  });
}

async function downloadBody(download: Download): Promise<Buffer> {
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

function row(page: Page, recordId: string) {
  return page.locator(`[data-record-id="${recordId}"]`);
}

async function fieldColumn(page: Page, fieldName: string): Promise<number> {
  await expect(page.getByRole("columnheader", { name: new RegExp(fieldName) })).toBeVisible();
  const headers = await page.getByRole("columnheader").allTextContents();
  const index = headers.findIndex((header) => header.includes(fieldName));
  expect(index).toBeGreaterThanOrEqual(0);
  return index;
}

function values(record: RecordResponse, fieldId: string): AttachmentValue[] {
  return (record.data[fieldId] ?? []) as AttachmentValue[];
}

test("Attachments secure attachment field lifecycle", async ({ browser }) => {
  test.setTimeout(300_000);
  const suffix = env("ATTACHMENTS_E2E_SUFFIX");
  const adminUsername = env("ATTACHMENTS_E2E_ADMIN_USERNAME");
  const adminPassword = env("ATTACHMENTS_E2E_ADMIN_PASSWORD");
  const contexts: BrowserContext[] = [];
  const adminContext = await browser.newContext({ baseURL: webOrigin });
  contexts.push(adminContext);
  await adminContext.grantPermissions(["clipboard-read", "clipboard-write"]);
  const adminPage = await adminContext.newPage();
  adminPage.setDefaultTimeout(12_000);
  await login(adminPage, adminUsername, adminPassword);
  await expect(adminPage).not.toHaveURL(/\/login$/);
  const admin = adminContext.request;

  const createField = async (
    tableId: string,
    name: string,
    fieldType: string,
    extra: Record<string, unknown> = {},
  ): Promise<FieldResponse> => json<FieldResponse>(await admin.post(`${apiOrigin}/api/tables/${tableId}/fields`, {
    data: { name, fieldType, ...extra },
  }));

  try {
    const table = await json<TableResponse>(await admin.post(`${apiOrigin}/api/tables`, {
      data: { name: `Attachments E2E Table ${suffix}` },
    }));
    const note = await createField(table.id, "说明", "text");
    const attachment = await createField(table.id, "附件资料", "attachment", {
      config: { multiple: true, maxFiles: 10 },
    });
    const readonlyAttachment = await createField(table.id, "只读附件", "attachment");
    let record = await json<RecordResponse>(await admin.post(`${apiOrigin}/api/tables/${table.id}/records`, {
      data: { data: { [table.primaryFieldId]: "附件记录", [note.id]: "初始说明" } },
    }));

    await test.step("Admin field UI exposes the attachment type and strict controls", async () => {
      await adminPage.goto("/admin/tables");
      await adminPage.locator(".schema-table-item").filter({ hasText: `Attachments E2E Table ${suffix}` }).click();
      await adminPage.getByRole("button", { name: /新增字段/ }).click();
      const dialog = adminPage.getByRole("dialog", { name: "新增字段" });
      await dialog.getByRole("combobox", { name: "字段类型" }).locator("..").click();
      await expect(adminPage.locator(".ant-select-dropdown:visible").getByText("附件", { exact: true })).toBeVisible();
      await adminPage.keyboard.press("Escape");
      await dialog.getByRole("button", { name: /取\s*消/ }).click();
    });

    await test.step("Drawer uploads multiple files, refreshes the Grid, and reports optimistic conflicts", async () => {
      await adminPage.goto(`/tables/${table.id}`);
      await expect(row(adminPage, record.id)).toBeVisible();
      await row(adminPage, record.id).getByRole("button", { name: /打开第/ }).click();
      const drawer = adminPage.getByRole("dialog", { name: "记录详情" });
      const panel = drawer.locator(".attachment-field-panel").first();
      await panel.locator('input[type="file"]').setInputFiles([
        { name: "fixture.pdf", mimeType: "application/pdf", buffer: PDF },
        { name: "fixture.png", mimeType: "image/png", buffer: PNG },
      ]);
      await expect(panel.getByText("fixture.pdf", { exact: true })).toBeVisible();
      await expect(panel.getByText("fixture.png", { exact: true })).toBeVisible();
      record = await json<RecordResponse>(await admin.get(`${apiOrigin}/api/records/${record.id}`));
      expect(record.version).toBe(2);
      expect(values(record, attachment.id).map((item) => item.name)).toEqual(["fixture.pdf", "fixture.png"]);

      await json(await admin.patch(`${apiOrigin}/api/records/${record.id}`, {
        data: { version: record.version, data: { [note.id]: "并发更新" } },
      }));
      await panel.locator('input[type="file"]').setInputFiles({
        name: "conflict.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("conflict"),
      });
      await expect(drawer.getByText("该记录已被其他用户修改，请加载最新数据后重新编辑。")).toBeVisible();
      await drawer.getByRole("button", { name: "加载最新" }).click();
      await expect(drawer.getByText("该记录已被其他用户修改，请加载最新数据后重新编辑。")).toBeHidden();
      record = await json<RecordResponse>(await admin.get(`${apiOrigin}/api/records/${record.id}`));
      expect(record.version).toBe(3);
      expect(values(record, attachment.id)).toHaveLength(2);
    });

    await test.step("Reorder, clipboard, remove, and authorized download stay ordered", async () => {
      const drawer = adminPage.getByRole("dialog", { name: "记录详情" });
      const panel = drawer.locator(".attachment-field-panel").first();
      await panel.locator('input[type="file"]').setInputFiles({
        name: "C.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("third attachment"),
      });
      await expect(panel.getByText("C.txt", { exact: true })).toBeVisible();
      await panel.getByRole("button", { name: "上移 C.txt" }).click();
      await expect.poll(() => panel.locator(".ant-list-item-meta-title").allTextContents())
        .toEqual(["fixture.pdf", "C.txt", "fixture.png"]);
      await panel.getByRole("button", { name: "上移 C.txt" }).click();
      await expect.poll(() => panel.locator(".ant-list-item-meta-title").allTextContents())
        .toEqual(["C.txt", "fixture.pdf", "fixture.png"]);
      await drawer.getByRole("button", { name: "Close" }).click();

      const attachmentColumn = await fieldColumn(adminPage, "附件资料");
      const attachmentCell = row(adminPage, record.id).locator(".grid-data-cell-inner").nth(attachmentColumn - 2);
      await attachmentCell.dispatchEvent("click");
      await adminPage.keyboard.press("Meta+C");
      await expect.poll(() => adminPage.evaluate<string>("navigator.clipboard.readText()"))
        .toBe("C.txt; fixture.pdf; fixture.png");
      await adminPage.getByRole("grid", { name: "数据记录表格" }).press("Meta+V");
      await expect(adminPage.getByText(/附件字段不能通过粘贴写入/)).toBeVisible();
      const attachmentDialog = adminPage.getByRole("dialog", { name: "附件" });
      if (await attachmentDialog.isVisible()) {
        await attachmentDialog.getByRole("button", { name: "Close" }).click();
        await expect(attachmentDialog).toBeHidden();
      }

      await row(adminPage, record.id).getByRole("button", { name: /打开第/ }).click();
      const reopened = adminPage.getByRole("dialog", { name: "记录详情" });
      const reopenedPanel = reopened.locator(".attachment-field-panel").first();
      await reopenedPanel.getByRole("button", { name: "移除 fixture.pdf" }).click();
      await adminPage.locator(".ant-popconfirm-buttons button.ant-btn-primary").click();
      await expect(reopenedPanel.getByText("fixture.pdf", { exact: true })).toBeHidden();
      record = await json<RecordResponse>(await admin.get(`${apiOrigin}/api/records/${record.id}`));
      expect(values(record, attachment.id).map((item) => item.name)).toEqual(["C.txt", "fixture.png"]);
      const downloadedAttachment = values(record, attachment.id)[0]!;
      const downloadPromise = adminPage.waitForEvent("download");
      await reopenedPanel.getByRole("button", { name: "下载 C.txt" }).click();
      const download = await downloadPromise;
      expect(download.suggestedFilename()).toBe("C.txt");
      expect(createHash("sha256").update(await downloadBody(download)).digest("hex"))
        .toBe(createHash("sha256").update("third attachment").digest("hex"));
      const direct = await admin.get(`${apiOrigin}/api/attachments/${downloadedAttachment.id}/download`);
      expect(direct.status()).toBe(200);
      expect(direct.headers()["content-disposition"]).toMatch(/^attachment;/);
      expect(direct.headers()["x-content-type-options"]).toBe("nosniff");
      expect(direct.headers()["cache-control"]).toBe("private, no-store");
      await reopened.getByRole("button", { name: "Close" }).click();
    });

    const exportRecord = await json<RecordResponse>(await admin.post(`${apiOrigin}/api/tables/${table.id}/records`, {
      data: { data: { [table.primaryFieldId]: "导出附件" } },
    }));
    const formulaFilenameUpload = await uploadOne(admin, exportRecord.id, attachment.id, 1, {
      name: "=malicious.pdf",
      mimeType: "application/pdf",
      buffer: PDF,
    });
    expect(formulaFilenameUpload.status()).toBe(200);

    const readonlyRecord = await json<RecordResponse>(await admin.post(`${apiOrigin}/api/tables/${table.id}/records`, {
      data: { data: { [table.primaryFieldId]: "只读附件记录" } },
    }));
    expect((await uploadOne(admin, readonlyRecord.id, readonlyAttachment.id, 1, {
      name: "readonly.pdf",
      mimeType: "application/pdf",
      buffer: PDF,
    })).status()).toBe(200);
    await json(await admin.patch(`${apiOrigin}/api/fields/${readonlyAttachment.id}`, { data: { readonly: true } }));

    const users: Array<IdResponse & { username: string; permission: "view" | "edit" | "unauthorized" }> = [];
    for (const permission of ["view", "edit", "unauthorized"] as const) {
      const username = `attachments_${permission}_${suffix}`;
      const user = await json<IdResponse>(await admin.post(`${apiOrigin}/api/users`, {
        data: { username, displayName: `Attachments ${permission}` },
      }));
      await json(await admin.put(`${apiOrigin}/api/users/${user.id}/permissions`, {
        data: { permissions: permission === "unauthorized" ? [] : [{ tableId: table.id, permission }] },
      }));
      users.push({ ...user, username, permission });
    }

    const viewUser = users.find((user) => user.permission === "view")!;
    const editUser = users.find((user) => user.permission === "edit")!;
    const unauthorizedUser = users.find((user) => user.permission === "unauthorized")!;
    const view = await userPage(browser, viewUser.username);
    const edit = await userPage(browser, editUser.username);
    const unauthorized = await userPage(browser, unauthorizedUser.username);
    contexts.push(view.context, edit.context, unauthorized.context);

    await test.step("View can download, edit can mutate, and an unauthorized user learns nothing", async () => {
      await view.page.goto(`/tables/${table.id}`);
      const viewColumn = await fieldColumn(view.page, "附件资料");
      const viewCell = row(view.page, record.id).getByRole("gridcell").nth(viewColumn);
      await expect(viewCell.getByRole("link", { name: /C.txt/ })).toBeVisible();
      const viewDownloadPromise = view.page.waitForEvent("download");
      await viewCell.getByRole("link", { name: /C.txt/ }).click();
      expect(createHash("sha256").update(await downloadBody(await viewDownloadPromise)).digest("hex"))
        .toBe(createHash("sha256").update("third attachment").digest("hex"));
      const current = await json<RecordResponse>(await view.context.request.get(`${apiOrigin}/api/records/${record.id}`));
      expect((await uploadOne(view.context.request, record.id, attachment.id, current.version, {
        name: "blocked.txt", mimeType: "text/plain", buffer: Buffer.from("blocked"),
      })).status()).toBe(403);

      const guessed = await view.context.request.get(`${apiOrigin}/api/attachments/${randomUUID()}/download`);
      expect(guessed.status()).toBe(404);
      expect(await guessed.json()).toEqual({ code: "ATTACHMENT_NOT_FOUND", message: expect.any(String), details: {} });
      const exactId = values(current, attachment.id)[0]!.id;
      const denied = await unauthorized.context.request.get(`${apiOrigin}/api/attachments/${exactId}/download`);
      expect(denied.status()).toBe(404);
      expect(await denied.json()).toEqual({ code: "ATTACHMENT_NOT_FOUND", message: expect.any(String), details: {} });
      expect((await unauthorized.context.request.get(`${apiOrigin}/api/records/${record.id}`)).status()).toBe(403);

      await edit.page.goto(`/tables/${table.id}`);
      await row(edit.page, readonlyRecord.id).getByRole("button", { name: /打开第/ }).click();
      const editDrawer = edit.page.getByRole("dialog", { name: "记录详情" });
      const readonlyPanel = editDrawer.locator(".attachment-field-panel").filter({ hasText: "readonly.pdf" });
      await expect(readonlyPanel.getByRole("button", { name: "上传附件" })).toBeDisabled();
      await expect(readonlyPanel.getByRole("button", { name: "移除 readonly.pdf" })).toBeDisabled();
      await expect(readonlyPanel.getByRole("button", { name: "上移 readonly.pdf" })).toBeDisabled();
      expect((await uploadOne(edit.context.request, readonlyRecord.id, readonlyAttachment.id, 2, {
        name: "readonly-blocked.txt", mimeType: "text/plain", buffer: Buffer.from("blocked"),
      })).status()).toBe(400);
      await editDrawer.getByRole("button", { name: "Close" }).click();
    });

    await test.step("Malicious files are rejected and traversal-like display names cannot expose storage", async () => {
      const maliciousRecord = await json<RecordResponse>(await admin.post(`${apiOrigin}/api/tables/${table.id}/records`, {
        data: { data: { [table.primaryFieldId]: "恶意文件校验" } },
      }));
      for (const file of [
        { name: "evil.exe", mimeType: "application/octet-stream", buffer: Buffer.from("MZ executable") },
        { name: "evil.svg", mimeType: "image/svg+xml", buffer: Buffer.from("<svg/>") },
        { name: "fake.pdf", mimeType: "application/pdf", buffer: Buffer.from("not a pdf") },
      ]) {
        const rejected = await uploadOne(admin, maliciousRecord.id, attachment.id, 1, file);
        expect(rejected.status()).toBe(400);
      }
      const traversal = await uploadOne(admin, maliciousRecord.id, attachment.id, 1, {
        name: "../safe.pdf", mimeType: "application/pdf", buffer: PDF,
      });
      expect(traversal.status()).toBe(200);
      const body = await traversal.json() as { attachments: Record<string, Array<Record<string, unknown>>> };
      expect(body.attachments[attachment.id]?.[0]).not.toHaveProperty("storagePath");
      expect(body.attachments[attachment.id]?.[0]).not.toHaveProperty("sha256");
    });

    await test.step("Attachment layout persists while query builders exclude the field", async () => {
      const viewList = await json<ViewResponse[]>(await admin.get(`${apiOrigin}/api/tables/${table.id}/views`));
      const viewId = viewList[0]!.id;
      const allFields = await json<FieldResponse[]>(await admin.get(`${apiOrigin}/api/tables/${table.id}/fields`));
      const order = [attachment.id, ...allFields.map((field) => field.id).filter((id) => id !== attachment.id)];
      const visibleConfig = {
        filterConjunction: "all",
        hiddenFieldIds: [],
        fieldOrder: order,
        columnWidths: { [attachment.id]: 260 },
        frozenFieldIds: [attachment.id],
      };
      await json(await admin.patch(`${apiOrigin}/api/views/${viewId}`, {
        data: { config: { ...visibleConfig, hiddenFieldIds: [attachment.id], frozenFieldIds: [] }, filters: [], sorts: [], groups: [] },
      }));
      await adminPage.goto(`/tables/${table.id}?view=${viewId}`);
      await expect(adminPage.getByRole("columnheader", { name: /附件资料/ })).toHaveCount(0);
      await json(await admin.patch(`${apiOrigin}/api/views/${viewId}`, {
        data: { config: visibleConfig, filters: [], sorts: [], groups: [] },
      }));
      await adminPage.reload();
      const attachmentHeader = adminPage.getByRole("columnheader", { name: /附件资料/ });
      await expect(attachmentHeader).toBeVisible();
      await expect(attachmentHeader).toHaveClass(/sticky/);
      expect((await attachmentHeader.boundingBox())?.width).toBeGreaterThan(250);

      for (const tool of ["筛选", "排序", "分组"] as const) {
        await adminPage.getByRole("button", { name: tool, exact: true }).click();
        const drawer = adminPage.getByRole("dialog", { name: tool });
        const addLabel = tool === "筛选" ? "新增条件" : `新增${tool}`;
        await drawer.getByRole("button", { name: addLabel }).click();
        const combobox = drawer.getByRole("combobox", { name: new RegExp(`${tool}字段 1`) });
        await combobox.locator("xpath=ancestor::*[contains(@class,'ant-select-selector')]").click();
        await expect(adminPage.locator(".ant-select-dropdown:visible").getByText("附件资料", { exact: true })).toHaveCount(0);
        await adminPage.keyboard.press("Escape");
        await drawer.getByRole("button", { name: "Close" }).click();
      }
    });

    await test.step("Export contains filenames only and protects spreadsheet formulas", async () => {
      const csv = await admin.post(`${apiOrigin}/api/tables/${table.id}/exports`, {
        data: { format: "csv", scope: "table", fieldIds: [attachment.id] },
      });
      expect(csv.status()).toBe(200);
      const csvBody = (await csv.body()).toString("utf8");
      expect(csvBody).toContain("'=malicious.pdf");
      expect(csvBody).not.toContain("storage/attachments");
      expect(csvBody).not.toContain("storagePath");
      const xlsx = await admin.post(`${apiOrigin}/api/tables/${table.id}/exports`, {
        data: { format: "xlsx", scope: "table", fieldIds: [attachment.id] },
      });
      expect(xlsx.status()).toBe(200);
      const xlsxBody = await xlsx.body();
      expect(xlsxBody.subarray(0, 2).toString("ascii")).toBe("PK");
      expect(xlsxBody.includes(Buffer.from("storage/attachments"))).toBe(false);
      expect(xlsxBody.includes(Buffer.from("storagePath"))).toBe(false);
    });
  } finally {
    await Promise.allSettled(contexts.map((context) => context.close()));
  }
});
