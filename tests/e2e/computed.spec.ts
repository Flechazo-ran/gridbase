import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing Computed fields E2E environment: ${name}`);
  return value;
}

const apiOrigin = process.env.TEST_E2E_API_ORIGIN ?? process.env.API_ORIGIN ?? "http://localhost:3101";

interface TableDto {
  id: string;
  name: string;
  primaryFieldId: string;
}

interface FieldDto {
  id: string;
  name: string;
  fieldType: string;
  readonly: boolean;
  config: Record<string, unknown>;
}

interface RecordDto {
  id: string;
  version: number;
  data: Record<string, unknown>;
  computedAccess?: Record<string, boolean>;
  relationDisplay?: Record<string, { accessible: boolean; values: Array<{ recordId: string; label: string; isDeleted: boolean }> }>;
}

async function login(page: Page, username: string, password: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("用户名").fill(username);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: /登录/ }).click();
}

async function json<T>(response: Awaited<ReturnType<APIRequestContext["get"]>>): Promise<T> {
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<T>;
}

function recordCell(page: Page, recordId: string, columnIndex: number) {
  return page.locator(`[data-record-id="${recordId}"]`).getByRole("gridcell").nth(columnIndex);
}

async function fieldColumn(page: Page, fieldName: string): Promise<number> {
  await expect(page.getByRole("columnheader", { name: new RegExp(fieldName) })).toBeVisible();
  const headers = await page.getByRole("columnheader").allTextContents();
  const index = headers.findIndex((header) => header.includes(fieldName));
  expect(index, `Missing Grid column ${fieldName}`).toBeGreaterThanOrEqual(0);
  return index;
}

test("Computed fields Lookup/Rollup lifecycle, security, layout, and performance smoke", async ({ browser }) => {
  test.setTimeout(360_000);
  const adminUsername = required("COMPUTED_E2E_ADMIN_USERNAME");
  const adminPassword = required("COMPUTED_E2E_ADMIN_PASSWORD");
  const userUsername = required("COMPUTED_E2E_USER_USERNAME");
  const userPassword = required("COMPUTED_E2E_USER_PASSWORD");
  const attemptId = `${Date.now().toString(36)}-${test.info().retry}`;
  const sourceTableName = `${required("COMPUTED_E2E_SOURCE_TABLE_NAME")} ${attemptId}`;
  const targetTableName = `${required("COMPUTED_E2E_TARGET_TABLE_NAME")} ${attemptId}`;
  const adminContext = await browser.newContext();
  const userContext = await browser.newContext();
  try {
    await adminContext.grantPermissions(["clipboard-read", "clipboard-write"]);
    const adminPage = await adminContext.newPage();
    const userPage = await userContext.newPage();
    await login(adminPage, adminUsername, adminPassword);
    await expect(adminPage).not.toHaveURL(/\/login$/);

    const targetTable = await json<TableDto>(await adminContext.request.post(`${apiOrigin}/api/tables`, {
      data: { name: targetTableName },
    }));
    const sourceTable = await json<TableDto>(await adminContext.request.post(`${apiOrigin}/api/tables`, {
      data: { name: sourceTableName },
    }));
    const createField = async (tableId: string, name: string, fieldType: string, config?: Record<string, unknown>) =>
      json<FieldDto>(await adminContext.request.post(`${apiOrigin}/api/tables/${tableId}/fields`, {
        data: { name, fieldType, ...(config ? { config } : {}) },
      }));

    const amount = await createField(targetTable.id, "金额", "currency", { currency: "CNY", precision: 2 });
    const quantity = await createField(targetTable.id, "数量", "number", { precision: 0 });
    const unitPrice = await createField(targetTable.id, "单价", "currency", { currency: "CNY", precision: 2 });
    const status = await createField(targetTable.id, "状态", "single_select");
    const activeOption = await json<{ id: string }>(await adminContext.request.post(`${apiOrigin}/api/fields/${status.id}/options`, {
      data: { label: "进行中", color: "green" },
    }));
    const historicalOption = await json<{ id: string }>(await adminContext.request.post(`${apiOrigin}/api/fields/${status.id}/options`, {
      data: { label: "已归档", color: "blue" },
    }));
    const targetFormula = await createField(targetTable.id, "目标总额", "formula", {
      expression: `FIELD("${quantity.id}") * FIELD("${unitPrice.id}")`,
      resultType: "currency",
      currency: "CNY",
      precision: 2,
    });

    const targetA = await json<RecordDto>(await adminContext.request.post(`${apiOrigin}/api/tables/${targetTable.id}/records`, {
      data: { data: {
        [targetTable.primaryFieldId]: "Target Alpha",
        [amount.id]: 100,
        [quantity.id]: 2,
        [unitPrice.id]: 50,
        [status.id]: activeOption.id,
      } },
    }));
    let targetB = await json<RecordDto>(await adminContext.request.post(`${apiOrigin}/api/tables/${targetTable.id}/records`, {
      data: { data: {
        [targetTable.primaryFieldId]: "Target Beta",
        [amount.id]: 200,
        [quantity.id]: 3,
        [unitPrice.id]: 100,
        [status.id]: historicalOption.id,
      } },
    }));
    await json(await adminContext.request.delete(`${apiOrigin}/api/field-options/${historicalOption.id}`));

    const relation = await createField(sourceTable.id, "关联记录", "relation", {
      targetTableId: targetTable.id,
      multiple: true,
    });
    const lookupName = await createField(sourceTable.id, "查找名称", "lookup", {
      relationFieldId: relation.id,
      targetFieldId: targetTable.primaryFieldId,
    });
    const lookupStatus = await createField(sourceTable.id, "查找状态", "lookup", {
      relationFieldId: relation.id,
      targetFieldId: status.id,
    });
    const lookupFormula = await createField(sourceTable.id, "查找目标总额", "lookup", {
      relationFieldId: relation.id,
      targetFieldId: targetFormula.id,
    });
    const rollupCount = await createField(sourceTable.id, "关联数量", "rollup", {
      relationFieldId: relation.id,
      aggregation: "count",
    });
    const rollupSum = await createField(sourceTable.id, "合计金额", "rollup", {
      relationFieldId: relation.id,
      targetFieldId: amount.id,
      aggregation: "sum",
    });
    const rollupAverage = await createField(sourceTable.id, "平均金额", "rollup", {
      relationFieldId: relation.id,
      targetFieldId: amount.id,
      aggregation: "average",
    });
    const rollupFormula = await createField(sourceTable.id, "目标总额合计", "rollup", {
      relationFieldId: relation.id,
      targetFieldId: targetFormula.id,
      aggregation: "sum",
    });
    const computedFields = [lookupName, lookupStatus, lookupFormula, rollupCount, rollupSum, rollupAverage, rollupFormula];
    let sourceRecord = await json<RecordDto>(await adminContext.request.post(`${apiOrigin}/api/tables/${sourceTable.id}/records`, {
      data: { data: {
        [sourceTable.primaryFieldId]: "Source Row",
        [relation.id]: [targetA.id, targetB.id],
      } },
    }));

    await test.step("Admin schema UI exposes Lookup/Rollup and the Grid renders ordered computed values", async () => {
      await adminPage.goto("/admin/tables");
      await adminPage.locator(".schema-table-item").filter({ hasText: sourceTableName }).click();
      await expect(adminPage.locator(".schema-field-pane").getByRole("row").filter({ hasText: "查找名称" })).toContainText("只读");
      await adminPage.getByRole("button", { name: /新增字段/ }).click();
      const fieldDialog = adminPage.getByRole("dialog", { name: "新增字段" });
      await fieldDialog.getByRole("combobox", { name: "字段类型" }).locator("..").click();
      await expect(adminPage.locator(".ant-select-dropdown:visible").getByText("查找引用", { exact: true })).toBeVisible();
      await expect(adminPage.locator(".ant-select-dropdown:visible").getByText("汇总", { exact: true })).toBeVisible();
      await expect(adminPage.locator(".ant-select-dropdown:visible").getByText("附件", { exact: true })).toBeVisible();
      await adminPage.keyboard.press("Escape");
      await fieldDialog.getByRole("button", { name: /取\s*消/ }).click();

      await adminPage.goto(`/tables/${sourceTable.id}`);
      const nameColumn = await fieldColumn(adminPage, "查找名称");
      const statusColumn = await fieldColumn(adminPage, "查找状态");
      const countColumn = await fieldColumn(adminPage, "关联数量");
      const sumColumn = await fieldColumn(adminPage, "合计金额");
      const averageColumn = await fieldColumn(adminPage, "平均金额");
      await expect(recordCell(adminPage, sourceRecord.id, nameColumn)).toContainText("Target Alpha");
      await expect(recordCell(adminPage, sourceRecord.id, nameColumn)).toContainText("Target Beta");
      await expect(recordCell(adminPage, sourceRecord.id, statusColumn)).toContainText("已归档");
      await expect(recordCell(adminPage, sourceRecord.id, countColumn)).toHaveText("2");
      await expect(recordCell(adminPage, sourceRecord.id, sumColumn)).toContainText("300.00");
      await expect(recordCell(adminPage, sourceRecord.id, averageColumn)).toContainText("150.00");

      await recordCell(adminPage, sourceRecord.id, nameColumn).click();
      await adminPage.getByRole("grid", { name: "数据记录表格" }).press("Meta+C");
      await expect.poll(() => adminPage.evaluate<string>("navigator.clipboard.readText()"), { timeout: 5_000 })
        .toBe("Target Alpha; Target Beta");
      await adminPage.evaluate(
        async () => (navigator as unknown as { clipboard: { writeText(value: string): Promise<void> } }).clipboard.writeText("overwrite"),
      );
      await adminPage.getByRole("grid", { name: "数据记录表格" }).press("Meta+V");
      await expect(adminPage.getByText(/计算字段为只读字段/)).toBeVisible();

      await adminPage.getByRole("button", { name: "打开第 1 条记录" }).click();
      const detailDrawer = adminPage.getByRole("dialog", { name: "记录详情" });
      await expect(detailDrawer.getByText("Target Alpha", { exact: true })).toBeVisible();
      await detailDrawer.getByRole("button", { name: "Close" }).click();
      await adminPage.getByRole("button", { name: /新增记录/ }).click();
      const createDrawer = adminPage.getByRole("dialog", { name: "新增记录" });
      await expect(createDrawer.getByText("计算字段，保存后自动生成").first()).toBeVisible();
      await createDrawer.getByRole("button", { name: "Close" }).click();
    });

    await test.step("Target and Relation mutations recalculate without extra Source versions", async () => {
      const beforeTargetChange = sourceRecord.version;
      targetB = await json<RecordDto>(await adminContext.request.patch(`${apiOrigin}/api/records/${targetB.id}`, {
        data: { version: targetB.version, data: { [amount.id]: 300, [quantity.id]: 4 } },
      }));
      sourceRecord = await json<RecordDto>(await adminContext.request.get(`${apiOrigin}/api/records/${sourceRecord.id}`));
      expect(sourceRecord.version).toBe(beforeTargetChange);
      expect(sourceRecord.data[rollupSum.id]).toBe(400);
      expect(sourceRecord.data[rollupFormula.id]).toBe(500);

      sourceRecord = await json<RecordDto>(await adminContext.request.patch(`${apiOrigin}/api/records/${sourceRecord.id}/cells/${relation.id}`, {
        data: { version: sourceRecord.version, value: [targetA.id] },
      }));
      expect(sourceRecord.version).toBe(beforeTargetChange + 1);
      expect(sourceRecord.data[lookupName.id]).toEqual(["Target Alpha"]);
      expect(sourceRecord.data[rollupCount.id]).toBe(1);
      expect(sourceRecord.data[rollupSum.id]).toBe(100);
    });

    await test.step("View layout supports computed fields while query builders exclude them", async () => {
      const views = await json<Array<{ id: string }>>(await adminContext.request.get(`${apiOrigin}/api/tables/${sourceTable.id}/views`));
      const view = await json<{ config: { filterConjunction: "all" | "any"; hiddenFieldIds: string[]; fieldOrder: string[]; columnWidths: Record<string, number>; frozenFieldIds: string[] } }>(
        await adminContext.request.get(`${apiOrigin}/api/views/${views[0]!.id}`),
      );
      await json(await adminContext.request.patch(`${apiOrigin}/api/views/${views[0]!.id}`, {
        data: { config: {
          ...view.config,
          hiddenFieldIds: [rollupAverage.id],
          fieldOrder: [rollupSum.id, lookupName.id],
          columnWidths: { [rollupSum.id]: 220 },
          frozenFieldIds: [rollupSum.id],
        } },
      }));
      await adminPage.reload();
      await expect(adminPage.getByRole("columnheader", { name: /平均金额/ })).toHaveCount(0);
      const sumHeader = adminPage.getByRole("columnheader", { name: /合计金额/ });
      await expect(sumHeader).toHaveCSS("position", "sticky");
      expect((await sumHeader.boundingBox())!.width).toBeGreaterThanOrEqual(220);

      for (const tool of ["筛选", "排序", "分组"] as const) {
        await adminPage.getByRole("button", { name: tool }).click();
        const drawer = adminPage.getByRole("dialog", { name: tool });
        await drawer.getByRole("button", { name: tool === "筛选" ? /新增条件/ : tool === "排序" ? /新增排序/ : /新增分组/ }).click();
        const fieldLabel = tool === "筛选" ? "筛选字段 1" : tool === "排序" ? "排序字段 1" : "分组字段 1";
        await drawer.getByRole("combobox", { name: fieldLabel }).locator("..").click({ force: true });
        await expect(adminPage.locator(".ant-select-dropdown:visible").getByText("查找名称", { exact: true })).toHaveCount(0);
        await expect(adminPage.locator(".ant-select-dropdown:visible").getByText("合计金额", { exact: true })).toHaveCount(0);
        await adminPage.keyboard.press("Escape");
        await drawer.getByRole("button", { name: tool === "筛选" ? "移除筛选" : "移除规则" }).click();
        await drawer.getByRole("button", { name: "Close" }).click();
      }
    });

    await test.step("Target permission is checked on every read and prevents aggregate inference", async () => {
      const users = await json<Array<{ id: string; username: string }>>(await adminContext.request.get(`${apiOrigin}/api/users`));
      const user = users.find((candidate) => candidate.username === userUsername)!;
      await json(await adminContext.request.put(`${apiOrigin}/api/users/${user.id}/permissions`, {
        data: { permissions: [
          { tableId: sourceTable.id, permission: "view" },
          { tableId: targetTable.id, permission: "view" },
        ] },
      }));
      await login(userPage, userUsername, userPassword);
      await expect(userPage).not.toHaveURL(/\/login$/);
      await expect(userPage).not.toHaveURL(/\/change-password$/);
      const visibleRecord = await json<RecordDto>(await userContext.request.get(`${apiOrigin}/api/records/${sourceRecord.id}`));
      expect(visibleRecord.data[lookupName.id]).toEqual(["Target Alpha"]);
      await userPage.goto(`/tables/${sourceTable.id}`);
      const userLookupColumn = await fieldColumn(userPage, "查找名称");
      await expect(recordCell(userPage, sourceRecord.id, userLookupColumn)).toContainText("Target Alpha");

      await json(await adminContext.request.put(`${apiOrigin}/api/users/${user.id}/permissions`, {
        data: { permissions: [{ tableId: sourceTable.id, permission: "view" }] },
      }));
      const redactedResponse = await userContext.request.get(`${apiOrigin}/api/records/${sourceRecord.id}`);
      const redactedText = await redactedResponse.text();
      expect(redactedResponse.status()).toBe(200);
      expect(redactedText).not.toContain(targetA.id);
      expect(redactedText).not.toContain("Target Alpha");
      const redacted = JSON.parse(redactedText) as RecordDto;
      expect(redacted.data[lookupName.id]).toBeNull();
      expect(redacted.data[rollupCount.id]).toBeNull();
      expect(redacted.computedAccess?.[lookupName.id]).toBe(false);
      const redactedFields = await json<Array<FieldDto & { computedMeta?: { accessible: boolean } }>>(
        await userContext.request.get(`${apiOrigin}/api/tables/${sourceTable.id}/fields`),
      );
      expect(redactedFields.find((field) => field.id === lookupName.id)).toMatchObject({
        config: {},
        computedMeta: { accessible: false },
      });
      await userPage.reload();
      await expect(userPage.getByText("无权查看").first()).toBeVisible();
      await expect(recordCell(userPage, sourceRecord.id, userLookupColumn)).toContainText("无权查看");
      expect((await userContext.request.post(`${apiOrigin}/api/tables/${sourceTable.id}/fields`, {
        data: { name: "禁止结构写入", fieldType: "lookup", config: { relationFieldId: relation.id, targetFieldId: amount.id } },
      })).status()).toBe(403);

      await json(await adminContext.request.put(`${apiOrigin}/api/users/${user.id}/permissions`, {
        data: { permissions: [
          { tableId: sourceTable.id, permission: "view" },
          { tableId: targetTable.id, permission: "view" },
        ] },
      }));
      await userPage.reload();
      await expect(recordCell(userPage, sourceRecord.id, userLookupColumn)).toContainText("Target Alpha");
    });

    await test.step("Deleted targets preserve Relation history but disappear from computed values", async () => {
      sourceRecord = await json<RecordDto>(await adminContext.request.patch(`${apiOrigin}/api/records/${sourceRecord.id}/cells/${relation.id}`, {
        data: { version: sourceRecord.version, value: [targetA.id, targetB.id] },
      }));
      const sourceVersionBeforeDelete = sourceRecord.version;
      await json(await adminContext.request.delete(`${apiOrigin}/api/records/${targetB.id}?version=${targetB.version}`));
      sourceRecord = await json<RecordDto>(await adminContext.request.get(`${apiOrigin}/api/records/${sourceRecord.id}`));
      expect(sourceRecord.version).toBe(sourceVersionBeforeDelete);
      expect(sourceRecord.data[lookupName.id]).toEqual(["Target Alpha", null]);
      expect(sourceRecord.data[rollupCount.id]).toBe(1);
      expect(sourceRecord.data[rollupSum.id]).toBe(100);
      expect(sourceRecord.relationDisplay?.[relation.id]?.values).toEqual(expect.arrayContaining([
        expect.objectContaining({ recordId: targetB.id, label: "Target Beta", isDeleted: true }),
      ]));
      await adminPage.reload();
      await expect(adminPage.getByText("已删除记录：Target Beta")).toBeVisible();
    });

    await test.step("Computed writes and dependency-breaking deletes are rejected", async () => {
      const computedWrite = await adminContext.request.patch(`${apiOrigin}/api/records/${sourceRecord.id}/cells/${lookupName.id}`, {
        data: { version: sourceRecord.version, value: "forbidden" },
      });
      expect(computedWrite.status()).toBe(400);
      expect((await computedWrite.json()).code).toBe("FIELD_TYPE_NOT_WRITABLE");
      expect((await adminContext.request.delete(`${apiOrigin}/api/fields/${relation.id}`)).status()).toBe(409);
      expect((await adminContext.request.delete(`${apiOrigin}/api/fields/${amount.id}`)).status()).toBe(409);
    });

    await test.step("10k Source rows remain server-paginated and browser-virtualized", async () => {
      for (let batch = 0; batch < 20; batch += 1) {
        await json(await adminContext.request.post(`${apiOrigin}/api/tables/${sourceTable.id}/records/batch-write`, {
          data: { creates: Array.from({ length: 500 }, (_, index) => ({
            clientId: `computed-${batch}-${index}`,
            data: { [sourceTable.primaryFieldId]: `Performance ${batch * 500 + index}` },
          })) },
        }));
      }
      const firstPage = await json<{ items: RecordDto[]; total: number; limit: number }>(await adminContext.request.post(`${apiOrigin}/api/tables/${sourceTable.id}/records/query`, {
        data: { limit: 200, offset: 0 },
      }));
      expect(firstPage.total).toBe(10_001);
      expect(firstPage.items).toHaveLength(200);
      expect(firstPage.limit).toBe(200);
      await adminPage.reload();
      await expect(adminPage.getByRole("grid", { name: "数据记录表格" })).toHaveAttribute("aria-rowcount", "10001");
      expect(await adminPage.locator("[data-record-id]").count()).toBeLessThan(100);
    });

    for (const field of computedFields) {
      await json(await adminContext.request.delete(`${apiOrigin}/api/fields/${field.id}`));
    }
    await json(await adminContext.request.delete(`${apiOrigin}/api/fields/${relation.id}`));
    await json(await adminContext.request.delete(`${apiOrigin}/api/fields/${amount.id}`));
  } finally {
    await Promise.allSettled([adminContext.close(), userContext.close()]);
  }
});
