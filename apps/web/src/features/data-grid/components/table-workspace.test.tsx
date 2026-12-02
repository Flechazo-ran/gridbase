import "@testing-library/jest-dom/vitest";

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { FieldDefinition, GridViewDto } from "@internal-multitable/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { TableWorkspace } from "./table-workspace";

const mocks = vi.hoisted(() => ({
  user: {
    id: "user-view",
    username: "view_user",
    displayName: "查看用户",
    isAdmin: false,
    mustChangePassword: false,
  },
  tables: vi.fn(),
  fields: vi.fn(),
  views: vi.fn(),
  personalView: vi.fn(),
  savePersonalView: vi.fn(),
  resetPersonalView: vi.fn(),
  updateView: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
  createRecord: vi.fn(),
  updateCell: vi.fn(),
  refreshRecords: vi.fn(),
  mergeRecord: vi.fn(),
  useTableRecords: vi.fn(),
  dataGridProps: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, replace: mocks.replace }),
}));
vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string }) => (
    <a href={href} {...props}>{children}</a>
  ),
}));
vi.mock("../../../auth/auth-context", () => ({
  useAuth: () => ({ loading: false, logout: vi.fn(), user: mocks.user }),
}));
vi.mock("../../../services/api-client", async () => {
  class ApiClientError extends Error {
    status = 403;
    code = "FORBIDDEN";
    details = {};
  }
  return {
    ApiClientError,
    tablesApi: { list: mocks.tables },
    fieldsApi: { list: mocks.fields },
    viewsApi: {
      list: mocks.views,
      personal: mocks.personalView,
      savePersonal: mocks.savePersonalView,
      resetPersonal: mocks.resetPersonalView,
      create: vi.fn(),
      update: mocks.updateView,
      remove: vi.fn(),
      reorder: vi.fn(),
    },
    recordsApi: {
      create: mocks.createRecord,
      get: vi.fn(),
      update: vi.fn(),
      updateCell: mocks.updateCell,
      updateDerivedCell: vi.fn(),
      batchWrite: vi.fn(),
      batchDelete: vi.fn(),
      summary: vi.fn().mockResolvedValue({ total: 0, numericSums: {}, optionCounts: {} }),
    },
    importExportApi: {
      preview: vi.fn(),
      validate: vi.fn(),
      commit: vi.fn(),
      cancel: vi.fn(),
      export: vi.fn(),
      template: vi.fn(),
    },
  };
});
vi.mock("../hooks/use-table-records", () => ({
  useTableRecords: (...args: unknown[]) => {
    mocks.useTableRecords(...args);
    return {
    records: [],
    total: 0,
    loading: false,
    loadingMore: false,
    error: null,
    loadMore: vi.fn(),
    refresh: mocks.refreshRecords,
    replaceRecord: vi.fn(),
    mergeRecord: mocks.mergeRecord,
    applyBatch: vi.fn(),
    removeRecords: vi.fn(),
    createRecord: mocks.createRecord,
    };
  },
}));
vi.mock("./data-grid", () => ({
  DataGrid: (props: { onViewConfigChange(config: GridViewDto["config"]): void; viewConfig: GridViewDto["config"] }) => {
    mocks.dataGridProps(props);
    return <div aria-label="虚拟化数据表格">Grid<button aria-label="模拟调整列宽" onClick={() => props.onViewConfigChange({ ...props.viewConfig, columnWidths: { ...props.viewConfig.columnWidths, "field-name": 320 } })} /></div>;
  },
}));

const primaryField: FieldDefinition = {
  id: "field-name",
  tableId: "table-a",
  name: "名称",
  fieldType: "text",
  position: 0,
  required: false,
  readonly: false,
  uniqueValue: false,
  config: {},
  isPrimary: true,
  options: [],
  createdAt: "2026-08-08T00:00:00.000Z",
  updatedAt: "2026-08-08T00:00:00.000Z",
};

const defaultView: GridViewDto = {
  id: "view-all",
  tableId: "table-a",
  name: "全部记录",
  type: "grid",
  position: 0,
  config: {
    filterConjunction: "all",
    hiddenFieldIds: [],
    fieldOrder: [],
    columnWidths: {},
    frozenFieldIds: [],
    density: "default",
    searchMode: "results_only",
    fillRules: [],
    groupAggregations: {},
  },
  filters: [],
  sorts: [],
  groups: [],
  createdBy: "admin",
  createdAt: "2026-08-09T00:00:00.000Z",
  updatedAt: "2026-08-09T00:00:00.000Z",
};

const secondView: GridViewDto = {
  ...defaultView,
  id: "view-second",
  name: "第二视图",
  position: 1,
};

describe("TableWorkspace", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    mocks.user.id = "user-view";
    mocks.user.displayName = "查看用户";
    mocks.user.isAdmin = false;
    mocks.tables.mockResolvedValue([
      {
        id: "table-a",
        name: "可访问表 A",
        effectivePermission: "view",
        primaryFieldId: "field-name",
      },
      {
        id: "table-b",
        name: "可访问表 B",
        effectivePermission: "edit",
        primaryFieldId: "field-b",
      },
    ]);
    mocks.fields.mockResolvedValue([primaryField]);
    mocks.views.mockResolvedValue([]);
    mocks.personalView.mockResolvedValue(null);
    mocks.savePersonalView.mockResolvedValue(null);
    mocks.resetPersonalView.mockResolvedValue(undefined);
  });

  it("renders only API-authorized table navigation and keeps view users read-only", async () => {
    render(<TableWorkspace tableId="table-a" />);
    expect(await screen.findByRole("heading", { name: "可访问表 A" })).toBeInTheDocument();
    expect(screen.getByText("可访问表 B")).toBeInTheDocument();
    expect(screen.getByLabelText("虚拟化数据表格")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /新增记录/ })).toBeDisabled();
    expect(screen.queryByRole("button", { name: /删除/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /导入/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /导出/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /用户管理/ })).not.toBeInTheDocument();
  });

  it("patches a contract amount response without refreshing loaded records", async () => {
    const amountField = { ...primaryField, id: "field-amount", name: "合同金额", fieldType: "currency" as const, isPrimary: false, config: { currency: "CNY", precision: 2 } };
    const receivedField = { ...primaryField, id: "field-received", name: "累计到账金额", fieldType: "currency" as const, isPrimary: false, config: { currency: "CNY", precision: 2 } };
    const remainingField = { ...primaryField, id: "field-remaining", name: "剩余应收", fieldType: "currency" as const, isPrimary: false, readonly: true, config: { currency: "CNY", precision: 2 } };
    const sourceRecord = {
      id: "contract-1",
      tableId: "table-a",
      version: 1,
      data: { "field-name": "合同 A", "field-amount": 100, "field-received": 40, "field-remaining": 60 },
      createdBy: null,
      updatedBy: null,
      createdAt: "2026-08-25T00:00:00.000Z",
      updatedAt: "2026-08-25T00:00:00.000Z",
    };
    const updated = { ...sourceRecord, version: 2, data: { ...sourceRecord.data, "field-amount": 120, "field-remaining": 80 } };
    mocks.tables.mockResolvedValueOnce([{ id: "table-a", name: "客户合同信息总表", effectivePermission: "edit", primaryFieldId: "field-name" }]);
    mocks.fields.mockResolvedValueOnce([primaryField, amountField, receivedField, remainingField]);
    mocks.updateCell.mockResolvedValueOnce(updated);

    render(<TableWorkspace tableId="table-a" />);
    await screen.findByRole("heading", { name: "客户合同信息总表" });
    await waitFor(() => expect(mocks.dataGridProps).toHaveBeenCalled());
    const gridProps = mocks.dataGridProps.mock.lastCall?.[0] as {
      onUpdateCell(item: typeof sourceRecord, field: typeof amountField, value: unknown): Promise<unknown>;
    };
    await gridProps.onUpdateCell(sourceRecord, amountField, 120);

    expect(mocks.updateCell).toHaveBeenCalledWith("contract-1", "field-amount", { version: 1, value: 120 });
    expect(mocks.mergeRecord).toHaveBeenCalledWith(updated, undefined);
    expect(mocks.refreshRecords).not.toHaveBeenCalled();
  });

  it("keeps a date-sorted contract grid local when a financial field changes", async () => {
    const amountField = { ...primaryField, id: "field-amount", name: "合同金额", fieldType: "currency" as const, isPrimary: false, config: { currency: "CNY", precision: 2 } };
    const signedDateField = { ...primaryField, id: "field-signed-date", name: "签约日期", fieldType: "date" as const, isPrimary: false, config: { includeTime: false, format: "YYYY-MM-DD" } };
    const sourceRecord = {
      id: "contract-1",
      tableId: "table-a",
      version: 1,
      data: { "field-name": "合同 A", "field-amount": 100, "field-signed-date": "2026-08-25" },
      createdBy: null,
      updatedBy: null,
      createdAt: "2026-08-25T00:00:00.000Z",
      updatedAt: "2026-08-25T00:00:00.000Z",
    };
    const updated = { ...sourceRecord, version: 2, data: { ...sourceRecord.data, "field-amount": 120 } };
    mocks.tables.mockResolvedValueOnce([{ id: "table-a", name: "客户合同信息总表", effectivePermission: "edit", primaryFieldId: "field-name" }]);
    mocks.fields.mockResolvedValueOnce([primaryField, amountField, signedDateField]);
    mocks.views.mockResolvedValueOnce([{ ...defaultView, sorts: [{ fieldId: "field-signed-date", direction: "asc" }] }]);
    mocks.updateCell.mockResolvedValueOnce(updated);

    render(<TableWorkspace tableId="table-a" />);
    await screen.findByRole("heading", { name: "客户合同信息总表" });
    await waitFor(() => expect(mocks.dataGridProps).toHaveBeenCalled());
    const gridProps = mocks.dataGridProps.mock.lastCall?.[0] as {
      onUpdateCell(item: typeof sourceRecord, field: typeof amountField, value: unknown): Promise<unknown>;
    };
    await gridProps.onUpdateCell(sourceRecord, amountField, 120);

    expect(mocks.mergeRecord).toHaveBeenCalledWith(updated, undefined);
    expect(mocks.refreshRecords).not.toHaveBeenCalled();
  });

  it("passes an explicit clear marker when a long-text cell is committed empty", async () => {
    const notesField = { ...primaryField, id: "field-notes", name: "备注", fieldType: "long_text" as const, isPrimary: false };
    const sourceRecord = {
      id: "contract-1",
      tableId: "table-a",
      version: 1,
      data: { "field-name": "合同 A", "field-notes": "交付演示数据 001" },
      createdBy: null,
      updatedBy: null,
      createdAt: "2026-08-25T00:00:00.000Z",
      updatedAt: "2026-08-25T00:00:00.000Z",
    };
    const updated = { ...sourceRecord, version: 2, data: { "field-name": "合同 A" } };
    mocks.tables.mockResolvedValueOnce([{ id: "table-a", name: "客户合同信息总表", effectivePermission: "edit", primaryFieldId: "field-name" }]);
    mocks.fields.mockResolvedValueOnce([primaryField, notesField]);
    mocks.updateCell.mockResolvedValueOnce(updated);

    render(<TableWorkspace tableId="table-a" />);
    await screen.findByRole("heading", { name: "客户合同信息总表" });
    await waitFor(() => expect(mocks.dataGridProps).toHaveBeenCalled());
    const gridProps = mocks.dataGridProps.mock.lastCall?.[0] as {
      onUpdateCell(item: typeof sourceRecord, field: typeof notesField, value: unknown): Promise<unknown>;
    };
    await gridProps.onUpdateCell(sourceRecord, notesField, "");

    expect(mocks.updateCell).toHaveBeenCalledWith("contract-1", "field-notes", { version: 1, value: "" });
    expect(mocks.mergeRecord).toHaveBeenCalledWith(updated, { clearedFieldIds: ["field-notes"] });
  });

  it("patches a single-contract derived amount locally without refreshing the grid", async () => {
    const amountField = { ...primaryField, id: "field-amount", name: "合同金额", fieldType: "currency" as const, isPrimary: false, config: { currency: "CNY", precision: 2 } };
    const receivedField = { ...primaryField, id: "field-received", name: "已支付金额", fieldType: "currency" as const, isPrimary: false, config: { currency: "CNY", precision: 2 } };
    const remainingField = { ...primaryField, id: "field-remaining", name: "未支付金额", fieldType: "currency" as const, isPrimary: false, readonly: true, config: { currency: "CNY", precision: 2 } };
    const sourceRecord = {
      id: "derived-1",
      tableId: "table-a",
      version: 1,
      data: { "field-name": "合同 A", "field-amount": 100, "field-received": 40, "field-remaining": 60 },
      sourceContracts: [{ recordId: "contract-1", version: 1 }],
      createdBy: null,
      updatedBy: null,
      createdAt: "2026-08-25T00:00:00.000Z",
      updatedAt: "2026-08-25T00:00:00.000Z",
    };
    const updatedSource = {
      id: "contract-1",
      tableId: "contracts",
      version: 2,
      data: { sourceAmount: 120 },
      createdBy: null,
      updatedBy: null,
      createdAt: "2026-08-25T00:00:00.000Z",
      updatedAt: "2026-08-25T00:01:00.000Z",
    };
    mocks.tables.mockResolvedValueOnce([{ id: "table-a", name: "客户管理表", effectivePermission: "edit", primaryFieldId: "field-name" }]);
    mocks.fields.mockResolvedValueOnce([primaryField, amountField, receivedField, remainingField]);
    const updateDerivedCell = (await import("../../../services/api-client")).recordsApi.updateDerivedCell as ReturnType<typeof vi.fn>;
    updateDerivedCell.mockResolvedValueOnce(updatedSource);

    render(<TableWorkspace tableId="table-a" />);
    await screen.findByRole("heading", { name: "客户管理表" });
    await waitFor(() => expect(mocks.dataGridProps).toHaveBeenCalled());
    const gridProps = mocks.dataGridProps.mock.lastCall?.[0] as {
      onUpdateCell(item: typeof sourceRecord, field: typeof amountField, value: unknown): Promise<unknown>;
    };
    await gridProps.onUpdateCell(sourceRecord, amountField, 120);

    expect(updateDerivedCell).toHaveBeenCalledWith("table-a", "derived-1", "field-amount", { version: 1, value: 120 });
    expect(mocks.mergeRecord).toHaveBeenCalledWith(expect.objectContaining({
      id: "derived-1",
      version: 2,
      data: expect.objectContaining({ "field-amount": 120, "field-received": 40, "field-remaining": 80 }),
      sourceContracts: [{ recordId: "contract-1", version: 2 }],
    }), undefined);
    expect(mocks.refreshRecords).not.toHaveBeenCalled();
  });

  it("collapses, expands, resizes, and restores the sidebar without losing the workspace", async () => {
    const first = render(<TableWorkspace tableId="table-a" />);
    expect(await screen.findByRole("heading", { name: "可访问表 A" })).toBeInTheDocument();
    expect(screen.getByLabelText("数据表导航")).toBeVisible();
    expect(screen.getByRole("separator", { name: "调整工作表导航宽度" })).toHaveAttribute(
      "aria-valuenow",
      "260",
    );

    fireEvent.keyDown(screen.getByRole("separator", { name: "调整工作表导航宽度" }), {
      key: "ArrowRight",
    });
    expect(screen.getByRole("separator", { name: "调整工作表导航宽度" })).toHaveAttribute(
      "aria-valuenow",
      "270",
    );
    expect(window.localStorage.getItem("workspace-sidebar-width")).toBe("270");

    fireEvent.click(screen.getByRole("button", { name: "收起工作表导航" }));
    expect(screen.getByRole("button", { name: "展开工作表导航" })).toBeVisible();
    expect(screen.queryByRole("separator", { name: "调整工作表导航宽度" })).not.toBeInTheDocument();
    expect(window.localStorage.getItem("workspace-sidebar-state")).toBe("collapsed");
    expect(screen.getByLabelText("虚拟化数据表格")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "可访问表 A" })).toBeInTheDocument();

    first.unmount();
    render(<TableWorkspace tableId="table-a" />);
    expect(await screen.findByRole("button", { name: "展开工作表导航" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "可访问表 A" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "展开工作表导航" }));
    expect(screen.getByRole("separator", { name: "调整工作表导航宽度" })).toHaveAttribute(
      "aria-valuenow",
      "270",
    );
    expect(window.localStorage.getItem("workspace-sidebar-state")).toBe("expanded");
    expect(screen.getByLabelText("虚拟化数据表格")).toBeInTheDocument();
  });

  it("moves admin settings into the account menu and opens the create Record drawer", async () => {
    mocks.user.id = "admin";
    mocks.user.displayName = "系统管理员";
    mocks.user.isAdmin = true;
    render(<TableWorkspace tableId="table-a" />);
    await screen.findByRole("heading", { name: "可访问表 A" });
    expect(screen.queryByRole("link", { name: /系统设置/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "当前账户：系统管理员" }));
    fireEvent.click(await screen.findByText("系统设置"));
    expect(mocks.push).toHaveBeenCalledWith("/admin/members");
    expect(screen.queryByRole("link", { name: /用户管理/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /更多操作/ })).toBeEnabled();
    expect(screen.getByRole("button", { name: /导出/ })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: /新增记录/ }));
    expect(await screen.findByRole("dialog")).toHaveTextContent("新增记录");
    expect(screen.getByLabelText("名称")).toBeInTheDocument();
  });

  it("shows import/template actions to edit users and data export to manage users", async () => {
    mocks.tables.mockResolvedValueOnce([{
      id: "table-a",
      name: "可访问表 A",
      effectivePermission: "edit",
      primaryFieldId: "field-name",
    }]);
    const { unmount } = render(<TableWorkspace tableId="table-a" />);
    expect(await screen.findByRole("heading", { name: "可访问表 A" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /更多操作/ })).toBeEnabled();
    expect(screen.queryByRole("button", { name: /导出/ })).not.toBeInTheDocument();
    unmount();

    mocks.tables.mockResolvedValueOnce([{
      id: "table-a",
      name: "可访问表 A",
      effectivePermission: "manage",
      primaryFieldId: "field-name",
    }]);
    render(<TableWorkspace tableId="table-a" />);
    expect(await screen.findByRole("button", { name: /更多操作/ })).toBeEnabled();
    expect(screen.getByRole("button", { name: /导出/ })).toBeEnabled();
  });

  it("blocks a table route that is missing from the permission-aware list", async () => {
    render(<TableWorkspace tableId="table-denied" />);
    expect(await screen.findByText("无法访问该数据表")).toBeInTheDocument();
    await waitFor(() => expect(mocks.tables).toHaveBeenCalled());
    expect(mocks.fields).not.toHaveBeenCalled();
    expect(mocks.views).not.toHaveBeenCalled();
  });

  it("shows public Views while keeping advanced toolbar controls hidden", async () => {
    mocks.views.mockResolvedValue([defaultView]);
    render(<TableWorkspace tableId="table-a" />);
    expect(await screen.findByRole("tab", { name: "全部记录" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /新建 View/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "字段配置" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "视图配置" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "筛选" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "分组" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "填色" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "排序" })).toBeEnabled();
  });

  it("keeps the record query stable when only a column width changes", async () => {
    const configuredView: GridViewDto = {
      ...defaultView,
      config: { ...defaultView.config, filterConjunction: "all" },
      filters: [{ fieldId: "field-name", operator: "contains", value: "Alpha" }],
      sorts: [{ fieldId: "field-name", direction: "asc" }],
      groups: [{ fieldId: "field-name", direction: "desc" }],
    };
    mocks.views.mockResolvedValue([configuredView, secondView]);
    render(<TableWorkspace tableId="table-a" />);
    expect(await screen.findByRole("tab", { name: "全部记录" })).toBeInTheDocument();
    const queryBefore = mocks.useTableRecords.mock.calls.at(-1)?.[1];
    expect(queryBefore).toMatchObject({
      filters: configuredView.filters,
      sorts: configuredView.sorts,
      groups: configuredView.groups,
    });

    fireEvent.click(screen.getByRole("button", { name: "模拟调整列宽" }));
    await waitFor(() => expect(mocks.useTableRecords.mock.calls.at(-1)?.[1]).toBe(queryBefore));
    expect(screen.getByRole("tab", { name: "全部记录" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "第二视图" })).toHaveAttribute("aria-selected", "false");
  });

  it("renames the View whose tab action was used instead of the previously active View", async () => {
    mocks.user.id = "admin";
    mocks.user.displayName = "系统管理员";
    mocks.user.isAdmin = true;
    mocks.views.mockResolvedValue([defaultView, secondView]);
    mocks.updateView.mockResolvedValue({ ...secondView, name: "第二视图已改名" });

    render(<TableWorkspace tableId="table-a" />);
    fireEvent.click(await screen.findByRole("button", { name: "重命名第二视图" }));
    fireEvent.change(screen.getByLabelText("View 名称"), {
      target: { value: "第二视图已改名" },
    });
    fireEvent.click(screen.getByRole("button", { name: /保\s*存/ }));

    await waitFor(() => expect(mocks.updateView).toHaveBeenCalledWith(
      "view-second",
      expect.objectContaining({ name: "第二视图已改名" }),
    ));
  });
});
