import { expect, test, type BrowserContext, type Page } from "@playwright/test";

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing Records E2E environment: ${name}`);
  return value;
}

const apiOrigin = process.env.API_ORIGIN ?? "http://localhost:3101";
const adminUsername = env("RECORDS_E2E_ADMIN_USERNAME");
const adminPassword = env("RECORDS_E2E_ADMIN_PASSWORD");
const editUsername = env("RECORDS_E2E_EDIT_USERNAME");
const viewUsername = env("RECORDS_E2E_VIEW_USERNAME");
const manageUsername = env("RECORDS_E2E_MANAGE_USERNAME");
const userPassword = env("RECORDS_E2E_USER_PASSWORD");
const tableName = env("RECORDS_E2E_TABLE_NAME");

async function login(page: Page, username: string, password: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("用户名").fill(username);
  await page.getByLabel("密码").fill(password);
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page).toHaveURL(/(?:\/|\/tables\/[0-9a-f-]+)$/);
}

test("Records authenticated Record API flow", async ({ browser }) => {
  const contexts: BrowserContext[] = [];
  async function authenticated(username: string, password: string) {
    const context = await browser.newContext();
    contexts.push(context);
    const page = await context.newPage();
    await login(page, username, password);
    return context;
  }

  const admin = await authenticated(adminUsername, adminPassword);
  const edit = await authenticated(editUsername, userPassword);
  const view = await authenticated(viewUsername, userPassword);
  const manage = await authenticated(manageUsername, userPassword);

  try {
    const usersResponse = await admin.request.get(`${apiOrigin}/api/users`);
    expect(usersResponse.status()).toBe(200);
    const users = (await usersResponse.json()) as Array<{ id: string; username: string }>;
    const userId = (username: string) => {
      const user = users.find((candidate) => candidate.username === username);
      if (!user) throw new Error(`Missing E2E user ${username}`);
      return user.id;
    };

    const tableResponse = await admin.request.post(`${apiOrigin}/api/tables`, {
      data: { name: tableName, description: "Records API E2E" },
    });
    expect(tableResponse.status()).toBe(201);
    const table = (await tableResponse.json()) as { id: string; primaryFieldId: string };
    const numberResponse = await admin.request.post(
      `${apiOrigin}/api/tables/${table.id}/fields`,
      { data: { name: "数量", fieldType: "number", config: { precision: 0 } } },
    );
    expect(numberResponse.status()).toBe(201);
    const numberField = (await numberResponse.json()) as { id: string };
    const uniqueResponse = await admin.request.post(
      `${apiOrigin}/api/tables/${table.id}/fields`,
      { data: { name: "编号", fieldType: "text", uniqueValue: true, config: {} } },
    );
    expect(uniqueResponse.status()).toBe(201);
    const uniqueField = (await uniqueResponse.json()) as { id: string };

    async function setPermission(username: string, permission: "view" | "edit" | "manage") {
      const response = await admin.request.put(
        `${apiOrigin}/api/users/${userId(username)}/permissions`,
        { data: { permissions: [{ tableId: table.id, permission }] } },
      );
      expect(response.status()).toBe(200);
    }
    await setPermission(editUsername, "edit");
    await setPermission(viewUsername, "view");
    await setPermission(manageUsername, "manage");

    const createdResponse = await edit.request.post(
      `${apiOrigin}/api/tables/${table.id}/records`,
      { data: { data: { [table.primaryFieldId]: "A", [numberField.id]: 10 } } },
    );
    expect(createdResponse.status()).toBe(201);
    const created = (await createdResponse.json()) as { id: string; version: number };
    expect(created.version).toBe(1);

    const cellResponse = await edit.request.patch(
      `${apiOrigin}/api/records/${created.id}/cells/${numberField.id}`,
      { data: { version: 1, value: 20 } },
    );
    expect(cellResponse.status()).toBe(200);
    const cellUpdated = (await cellResponse.json()) as { version: number; data: Record<string, unknown> };
    expect(cellUpdated.version).toBe(2);
    expect(cellUpdated.data[numberField.id]).toBe(20);

    const staleResponse = await edit.request.patch(
      `${apiOrigin}/api/records/${created.id}/cells/${numberField.id}`,
      { data: { version: 1, value: 30 } },
    );
    expect(staleResponse.status()).toBe(409);
    expect((await staleResponse.json()).code).toBe("RECORD_VERSION_CONFLICT");

    const concurrent = await Promise.all([
      edit.request.post(`${apiOrigin}/api/tables/${table.id}/records`, {
        data: { data: { [table.primaryFieldId]: "Unique A", [uniqueField.id]: "E2E-UNIQUE" } },
      }),
      edit.request.post(`${apiOrigin}/api/tables/${table.id}/records`, {
        data: { data: { [table.primaryFieldId]: "Unique B", [uniqueField.id]: "E2E-UNIQUE" } },
      }),
    ]);
    expect(concurrent.map((response) => response.status()).sort()).toEqual([201, 409]);
    expect((await concurrent.find((response) => response.status() === 409)!.json()).code).toBe(
      "UNIQUE_FIELD_CONFLICT",
    );

    const viewList = await view.request.get(`${apiOrigin}/api/tables/${table.id}/records`);
    expect(viewList.status()).toBe(200);
    const viewWrite = await view.request.patch(`${apiOrigin}/api/records/${created.id}`, {
      data: { version: 2, data: { [table.primaryFieldId]: "Blocked" } },
    });
    expect(viewWrite.status()).toBe(403);

    const editWrite = await edit.request.patch(`${apiOrigin}/api/records/${created.id}`, {
      data: { version: 2, data: { [table.primaryFieldId]: "Edited" } },
    });
    expect(editWrite.status()).toBe(200);
    const editDelete = await edit.request.delete(
      `${apiOrigin}/api/records/${created.id}?version=3`,
    );
    expect(editDelete.status()).toBe(403);
    const manageDelete = await manage.request.delete(
      `${apiOrigin}/api/records/${created.id}?version=3`,
    );
    expect(manageDelete.status()).toBe(200);

    const batchRecords: Array<{ id: string; version: number }> = [];
    for (const name of ["Batch A", "Batch B"]) {
      const response = await edit.request.post(`${apiOrigin}/api/tables/${table.id}/records`, {
        data: { data: { [table.primaryFieldId]: name } },
      });
      expect(response.status()).toBe(201);
      batchRecords.push((await response.json()) as { id: string; version: number });
    }
    const batchItems = batchRecords.map(({ id, version }) => ({ id, version }));
    const failedBatch = await manage.request.post(
      `${apiOrigin}/api/tables/${table.id}/records/batch-delete`,
      {
        data: {
          records: [batchItems[0], { id: batchItems[1]!.id, version: 2 }],
        },
      },
    );
    expect(failedBatch.status()).toBe(409);
    for (const record of batchRecords) {
      expect((await view.request.get(`${apiOrigin}/api/records/${record.id}`)).status()).toBe(200);
    }
    const successfulBatch = await manage.request.post(
      `${apiOrigin}/api/tables/${table.id}/records/batch-delete`,
      { data: { records: batchItems } },
    );
    expect(successfulBatch.status()).toBe(200);
  } finally {
    await Promise.allSettled(contexts.map((context) => context.close()));
  }
});
