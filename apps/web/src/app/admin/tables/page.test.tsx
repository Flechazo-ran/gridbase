import "@testing-library/jest-dom/vitest";

import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import TablesAdminPage from "./page";

const mocks = vi.hoisted(() => ({
  tableList: vi.fn(),
  tableCreate: vi.fn(),
  tableUpdate: vi.fn(),
  tableRemove: vi.fn(),
  tableReorder: vi.fn(),
  setPrimary: vi.fn(),
  fieldList: vi.fn(),
  fieldCreate: vi.fn(),
  fieldUpdate: vi.fn(),
  fieldRemove: vi.fn(),
  fieldReorder: vi.fn(),
  optionList: vi.fn(),
  optionCreate: vi.fn(),
  optionUpdate: vi.fn(),
  optionRemove: vi.fn(),
  optionReorder: vi.fn(),
  formulaValidate: vi.fn(),
}));

const table = {
  id: "table-1",
  name: "测试数据表",
  description: "结构测试",
  position: 0,
  primaryFieldId: "field-primary",
  primaryField: { id: "field-primary", name: "名称", fieldType: "text" },
  fieldCount: 3,
  createdAt: "2026-08-07T00:00:00.000Z",
  updatedAt: "2026-08-07T00:00:00.000Z",
  effectivePermission: "manage",
} as const;

const fields = [
  {
    id: "field-primary",
    tableId: table.id,
    name: "名称",
    fieldType: "text",
    position: 0,
    required: false,
    readonly: false,
    uniqueValue: false,
    config: {},
    isPrimary: true,
    options: [],
    createdAt: table.createdAt,
    updatedAt: table.updatedAt,
  },
  {
    id: "field-number",
    tableId: table.id,
    name: "数量",
    fieldType: "number",
    position: 1,
    required: false,
    readonly: false,
    uniqueValue: false,
    config: { precision: 0 },
    isPrimary: false,
    options: [],
    createdAt: table.createdAt,
    updatedAt: table.updatedAt,
  },
  {
    id: "field-status",
    tableId: table.id,
    name: "状态",
    fieldType: "single_select",
    position: 2,
    required: false,
    readonly: false,
    uniqueValue: false,
    config: {},
    isPrimary: false,
    options: [
      {
        id: "option-1",
        fieldId: "field-status",
        label: "待处理",
        color: "gold",
        position: 0,
        createdAt: table.createdAt,
      },
    ],
    createdAt: table.createdAt,
    updatedAt: table.updatedAt,
  },
] as const;

vi.mock("next/link", () => ({
  default: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/admin/tables",
  useRouter: () => ({ replace: vi.fn() }),
}));

vi.mock("../../../auth/auth-context", () => ({
  useAuth: () => ({
    loading: false,
    logout: vi.fn(),
    user: {
      id: "admin-1",
      username: "admin",
      displayName: "系统管理员",
      isAdmin: true,
      mustChangePassword: false,
    },
  }),
}));

vi.mock("../../../services/api-client", () => ({
  ApiClientError: class extends Error {},
  tablesApi: {
    list: mocks.tableList,
    create: mocks.tableCreate,
    update: mocks.tableUpdate,
    remove: mocks.tableRemove,
    reorder: mocks.tableReorder,
    setPrimaryField: mocks.setPrimary,
  },
  fieldsApi: {
    list: mocks.fieldList,
    create: mocks.fieldCreate,
    update: mocks.fieldUpdate,
    remove: mocks.fieldRemove,
    reorder: mocks.fieldReorder,
    listOptions: mocks.optionList,
    createOption: mocks.optionCreate,
    updateOption: mocks.optionUpdate,
    removeOption: mocks.optionRemove,
    reorderOptions: mocks.optionReorder,
  },
  formulasApi: { validate: mocks.formulaValidate },
}));

describe("TablesAdminPage", () => {
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.tableList.mockReset().mockResolvedValue([table]);
    mocks.tableCreate.mockReset().mockResolvedValue(table);
    mocks.tableUpdate.mockReset().mockResolvedValue(table);
    mocks.tableRemove.mockReset().mockResolvedValue(undefined);
    mocks.tableReorder.mockReset().mockResolvedValue([table]);
    mocks.setPrimary.mockReset().mockResolvedValue(table);
    mocks.fieldList.mockReset().mockResolvedValue(fields);
    mocks.fieldCreate.mockReset().mockResolvedValue(fields[1]);
    mocks.fieldUpdate.mockReset().mockResolvedValue(fields[1]);
    mocks.fieldRemove.mockReset().mockResolvedValue(undefined);
    mocks.fieldReorder.mockReset().mockResolvedValue(fields);
    mocks.optionList.mockReset().mockResolvedValue(fields[2].options);
    mocks.optionCreate.mockReset().mockResolvedValue(fields[2].options[0]);
    mocks.optionUpdate.mockReset().mockResolvedValue(fields[2].options[0]);
    mocks.optionRemove.mockReset().mockResolvedValue(undefined);
    mocks.optionReorder.mockReset().mockResolvedValue(fields[2].options);
  });

  it("renders the table catalog, field list, and default primary marker", async () => {
    render(<TablesAdminPage />);

    await screen.findByText("结构测试");
    expect(screen.getByText("3 字段")).toBeVisible();
    expect((await screen.findAllByText("名称")).length).toBeGreaterThan(0);
    expect(screen.getByText("主字段")).toBeVisible();
    expect(screen.getByRole("button", { name: "删除字段 名称" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "上移数据表 测试数据表" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "下移数据表 测试数据表" })).toBeDisabled();
    expect(consoleError.mock.calls.flat().join(" ")).not.toContain(
      "Instance created by `useForm` is not connected",
    );
  });

  it("creates a table and prevents an empty form submission", async () => {
    render(<TablesAdminPage />);
    await screen.findByText("结构测试");
    fireEvent.click(screen.getByRole("button", { name: /新增数据表/ }));
    expect(
      await screen.findByText("创建后系统将自动生成主字段“名称”。"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "创建数据表" }));
    await screen.findByText("请输入表名称");
    expect(mocks.tableCreate).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("表名称"), {
      target: { value: "新数据表" },
    });
    fireEvent.change(screen.getByLabelText("描述"), {
      target: { value: "新结构" },
    });
    fireEvent.click(screen.getByRole("button", { name: "创建数据表" }));
    await waitFor(() =>
      expect(mocks.tableCreate).toHaveBeenCalledWith({
        name: "新数据表",
        description: "新结构",
      }),
    );
  });

  it("shows basic and relation field types with dynamic config inputs", async () => {
    render(<TablesAdminPage />);
    await screen.findByText("结构测试");
    fireEvent.click(screen.getByRole("button", { name: /新增字段/ }));
    const dialog = await screen.findByRole("dialog", { name: "新增字段" });
    fireEvent.mouseDown(within(dialog).getByRole("combobox", { name: "字段类型" }));
    for (const label of [
      "单行文本",
      "多行文本",
      "数字",
      "金额",
      "日期",
      "复选框",
      "单选",
      "多选",
      "附件",
      "关联记录",
      "公式",
      "查找引用",
      "汇总",
    ]) {
      expect((await screen.findAllByText(label)).length).toBeGreaterThan(0);
    }
    const numberOptions = screen.getAllByText("数字");
    fireEvent.click(numberOptions[numberOptions.length - 1]!);
    expect(await screen.findByLabelText("小数位数")).toBeVisible();
    fireEvent.mouseDown(within(dialog).getByRole("combobox", { name: "字段类型" }));
    fireEvent.click(screen.getAllByText("公式").at(-1)!);
    expect(await screen.findByLabelText("公式表达式")).toBeVisible();
    expect(screen.getByText("结果类型")).toBeInTheDocument();
    fireEvent.mouseDown(within(dialog).getByRole("combobox", { name: "字段类型" }));
    fireEvent.click(screen.getAllByText("查找引用").at(-1)!);
    const relationSelect = within(dialog).getByRole("combobox", { name: "计算字段关联字段" });
    const targetSelect = within(dialog).getByRole("combobox", { name: "计算目标字段" });
    expect(relationSelect.closest(".ant-select")).toBeVisible();
    expect(targetSelect).toBeDisabled();
    fireEvent.mouseDown(within(dialog).getByRole("combobox", { name: "字段类型" }));
    fireEvent.click(screen.getAllByText("附件").at(-1)!);
    expect(await screen.findByText("允许多个文件")).toBeVisible();
    expect(screen.getByText("最多文件数")).toBeVisible();
    expect(within(dialog).getByRole("switch", { name: "必填" })).toBeDisabled();
    expect(within(dialog).getByRole("switch", { name: "唯一值" })).toBeDisabled();
  });

  it("shows the persisted field type on edit and submits a selected replacement", async () => {
    render(<TablesAdminPage />);
    const editButton = await screen.findByRole("button", { name: "编辑字段 数量" });
    fireEvent.click(editButton);
    const dialog = await screen.findByRole("dialog", { name: "编辑字段" });
    expect(await within(dialog).findByDisplayValue("数量")).toHaveValue("数量");
    const typeSelect = within(dialog).getByRole("combobox", { name: "字段类型" });
    expect(typeSelect).not.toBeDisabled();
    fireEvent.mouseDown(typeSelect);
    fireEvent.click(screen.getAllByText("金额").at(-1)!);
    fireEvent.click(within(dialog).getByRole("button", { name: "保存字段" }));
    await waitFor(() =>
      expect(mocks.fieldUpdate).toHaveBeenCalledWith("field-number", expect.objectContaining({
        fieldType: "currency",
      })),
    );

    fireEvent.click(screen.getByRole("button", { name: "设 数量 为主字段" }));
    await waitFor(() =>
      expect(mocks.setPrimary).toHaveBeenCalledWith(table.id, "field-number"),
    );
  });

  it("reorders tables and shows the soft-delete confirmation", async () => {
    const second = {
      ...table,
      id: "table-2",
      name: "第二张表",
      position: 1,
      primaryFieldId: "field-2",
      primaryField: { id: "field-2", name: "名称", fieldType: "text" as const },
    };
    mocks.tableList.mockResolvedValue([table, second]);
    mocks.tableReorder.mockResolvedValue([second, table]);
    render(<TablesAdminPage />);
    await screen.findByText("第二张表");
    fireEvent.click(screen.getByRole("button", { name: "下移数据表 测试数据表" }));
    await waitFor(() =>
      expect(mocks.tableReorder).toHaveBeenCalledWith(["table-2", "table-1"]),
    );

    fireEvent.click(screen.getByRole("button", { name: "删除数据表 测试数据表" }));
    expect(
      await screen.findByText(
        "删除后数据表将进入逻辑删除状态，后续由回收站功能提供恢复。",
      ),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(mocks.tableRemove).toHaveBeenCalledWith(table.id));
  });

  it("opens select option management and creates a controlled-color option", async () => {
    render(<TablesAdminPage />);
    await screen.findByText("结构测试");
    fireEvent.click(screen.getByRole("button", { name: "管理 状态 选项" }));
    const dialog = await screen.findByRole("dialog", { name: "选项管理：状态" });
    expect(await within(dialog).findByText("待处理")).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText("选项名称"), {
      target: { value: "处理中" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "新增选项" }));
    await waitFor(() =>
      expect(mocks.optionCreate).toHaveBeenCalledWith("field-status", {
        label: "处理中",
        color: null,
      }),
    );
  });
});
