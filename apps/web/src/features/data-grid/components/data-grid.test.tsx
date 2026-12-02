import "@testing-library/jest-dom/vitest";

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { FieldDefinition, FieldType, JsonValue, TableRecordDto } from "@internal-multitable/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cellEditorRegistry } from "../editors/cell-editors";
import { renderCellValue, serializeCellValue } from "../renderers/cell-renderers";
import { clampColumnWidth, DataGrid, defaultFieldWidth, MAX_COLUMN_WIDTH, MIN_COLUMN_WIDTH } from "./data-grid";
import { DataGridToolbar } from "./data-grid-toolbar";

const virtual = vi.hoisted(() => ({ useVirtualizer: vi.fn() }));

vi.mock("@tanstack/react-virtual", () => ({ useVirtualizer: virtual.useVirtualizer }));

function field(
  id: string,
  fieldType: FieldType,
  overrides: Partial<FieldDefinition> = {},
): FieldDefinition {
  return {
    id,
    tableId: "table-id",
    name: id,
    fieldType,
    position: 0,
    required: false,
    readonly: false,
    uniqueValue: false,
    config:
      fieldType === "number"
        ? { precision: 0 }
        : fieldType === "currency"
          ? { currency: "CNY", precision: 2 }
          : fieldType === "date"
            ? { includeTime: false, format: "YYYY/MM/DD" }
            : {},
    isPrimary: id === "name",
    options: [],
    createdAt: "2026-08-08T00:00:00.000Z",
    updatedAt: "2026-08-08T00:00:00.000Z",
    ...overrides,
  };
}

const fields = [field("name", "text"), field("count", "number")];

function record(index: number, data?: Record<string, JsonValue>): TableRecordDto {
  return {
    id: `record-${index}`,
    tableId: "table-id",
    data: data ?? { name: `Row ${index}`, count: index },
    version: 1,
    createdBy: null,
    updatedBy: null,
    createdAt: "2026-08-08T00:00:00.000Z",
    updatedAt: "2026-08-08T00:00:00.000Z",
  };
}

function gridProps(overrides: Record<string, unknown> = {}) {
  return {
    fields,
    records: [record(1), record(2)],
    total: 2,
    permission: "edit" as const,
    loading: false,
    loadingMore: false,
    searchActive: false,
    onLoadMore: vi.fn(),
    onOpenRecord: vi.fn(),
    onSelectionChange: vi.fn(),
    onUpdateCell: vi.fn(async (item: TableRecordDto) => item),
    onBatchWrite: vi.fn(async () => ({ updated: [], created: [] })),
    onMutationError: vi.fn(),
    ...overrides,
  };
}

describe("DataGrid", () => {
  const measure = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    virtual.useVirtualizer.mockImplementation(({ count }: { count: number }) => ({
      getTotalSize: () => count * 42,
      getVirtualItems: () =>
        Array.from({ length: Math.min(count, 2) }, (_, index) => ({
          index,
          key: index,
          size: 42,
          start: index * 42,
        })),
      scrollToIndex: vi.fn(),
      measure,
    }));
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn(), readText: vi.fn() },
    });
  });

  it("configures row virtualization and renders only virtual rows", () => {
    const records = Array.from({ length: 10_000 }, (_, index) => record(index));
    const { container } = render(<DataGrid {...gridProps({ records, total: 10_000 })} />);
    expect(virtual.useVirtualizer).toHaveBeenCalledWith(
      expect.objectContaining({ count: 10_000, overscan: 15, useFlushSync: false }),
    );
    expect(container.querySelectorAll("[data-record-id]")).toHaveLength(2);
    expect(screen.getByText("name")).toBeInTheDocument();
    expect(screen.getByText("主字段")).toBeInTheDocument();
  });

  it("keeps cell state when query results change without changing table or View", () => {
    const { container, rerender } = render(
      <DataGrid {...gridProps({ stateResetKey: "table-id:view-id" })} />,
    );
    fireEvent.click(container.querySelector('[data-cell="0:0"]')!);
    expect(container.querySelector('[data-cell="0:0"]')).toHaveClass("active");

    rerender(
      <DataGrid
        {...gridProps({
          records: [record(1, { name: "Filtered Row", count: 1 })],
          total: 1,
          stateResetKey: "table-id:view-id",
        })}
      />,
    );

    expect(container.querySelector('[data-cell="0:0"]')).toHaveClass("active");
  });

  it("uses one fixed gutter for row numbers and row selection", () => {
    const { container } = render(<DataGrid {...gridProps()} />);
    const row = container.querySelector('[data-record-id="record-1"]')!;
    const rowNumber = screen.getByRole("button", { name: "打开第 1 条记录" });
    const rowSelection = screen.getByLabelText("选择第 1 条记录");
    const gutter = rowSelection.closest("[role=gridcell]")!;

    expect(row.querySelectorAll("[role=gridcell]")).toHaveLength(fields.length + 1);
    expect(gutter).toHaveStyle({ width: "42px" });
    expect(gutter).toContainElement(rowNumber);
    expect(gutter).toContainElement(rowSelection);

    fireEvent.click(rowSelection);

    expect(rowSelection).toBeChecked();
    expect(gutter).toHaveClass("row-selected");
  });

  it("keeps an explicit participant status width and allows it to be resized", () => {
    const participant = field("participant", "single_select", {
      name: "参编状态",
      options: [
        { id: "joined", fieldId: "participant", label: "已参编已签合同", color: "green", position: 0, isDeleted: false, createdAt: "2026-08-08T00:00:00.000Z", deletedAt: null },
        { id: "unsigned", fieldId: "participant", label: "已参编未签合同", color: "gold", position: 1, isDeleted: false, createdAt: "2026-08-08T00:00:00.000Z", deletedAt: null },
        { id: "outside", fieldId: "participant", label: "已签合同但未列入参编名单", color: "red", position: 2, isDeleted: false, createdAt: "2026-08-08T00:00:00.000Z", deletedAt: null },
        { id: "pending", fieldId: "participant", label: "未参编未签合同", color: "blue", position: 3, isDeleted: false, createdAt: "2026-08-08T00:00:00.000Z", deletedAt: null },
      ],
    });
    const { container } = render(<DataGrid {...gridProps({
      fields: [participant],
      records: [record(1, { participant: "joined" })],
      viewConfig: {
        filterConjunction: "all",
        hiddenFieldIds: [],
        fieldOrder: [],
        columnWidths: { participant: 120 },
        frozenFieldIds: [],
        searchMode: "results_only",
        fillRules: [],
        groupAggregations: {},
      },
    })} />);

    expect(screen.getByRole("columnheader", { name: /参编状态/ })).toHaveStyle({ width: "120px" });
    expect(screen.getByLabelText("调整参编状态列宽")).toBeInTheDocument();
    expect(container.querySelector('[data-record-id="record-1"] [role="gridcell"]:nth-child(1)')).toHaveStyle({ width: "42px" });
    expect(container.querySelector('[data-record-id="record-1"] [role="gridcell"]:nth-child(2)')).toHaveStyle({ width: "120px" });
    expect(container.querySelector(".participant-status-tag")).toHaveClass("status-success");
    expect(container.querySelector(".participant-status-label")).toHaveTextContent("已参编已签");
  });

  it("uses compact content-aware defaults for common business fields", () => {
    expect(defaultFieldWidth(field("amount", "currency", { name: "合同金额" }))).toBe(144);
    expect(defaultFieldWidth(field("signedAt", "date", { name: "签订时间" }))).toBe(132);
    expect(defaultFieldWidth(field("status", "single_select", {
      name: "参编状态",
      readonly: true,
      options: [{ id: "outside", fieldId: "status", label: "已签合同但未列入参编名单", color: "red", position: 0, isDeleted: false, createdAt: "2026-08-08T00:00:00.000Z", deletedAt: null }],
    }))).toBe(132);
    expect(defaultFieldWidth(field("long", "text", { name: "一段很长很长的业务字段标题" }))).toBe(221);
  });

  it("opens and focuses the field editor through a real cell double click", async () => {
    const { container } = render(<DataGrid {...gridProps()} />);
    const cell = container.querySelector('[data-cell="0:1"]')!;

    fireEvent.doubleClick(cell);

    const editor = await screen.findByLabelText("编辑count");
    expect(editor).toBeVisible();
    expect(editor).toHaveFocus();
  });

  it("keeps the same cell DOM node across the first native click before dblclick", async () => {
    const { container } = render(<DataGrid {...gridProps()} />);
    const cell = container.querySelector('[data-cell="0:1"]') as HTMLElement;
    const innerBefore = cell.querySelector(".grid-data-cell-inner");

    fireEvent.pointerDown(cell);
    fireEvent.pointerUp(cell);
    fireEvent.click(cell);
    await waitFor(() => expect(cell.querySelector(".grid-data-cell-inner")).toBe(innerBefore));
    expect(cell.querySelector(".grid-data-cell-inner")).toBe(innerBefore);

    fireEvent.pointerDown(cell);
    fireEvent.pointerUp(cell);
    fireEvent.click(cell);
    fireEvent.doubleClick(cell);
    expect(await screen.findByLabelText("编辑count")).toBeVisible();
  });

  it("single click only selects an editable cell", async () => {
    const onPrimaryFieldClick = vi.fn();
    const { container } = render(<DataGrid {...gridProps({ onPrimaryFieldClick })} />);
    const cell = container.querySelector('[data-cell="0:0"]')!;

    fireEvent.click(cell);
    await new Promise((resolve) => window.setTimeout(resolve, 240));

    expect(container.querySelector('[data-cell="0:0"]')).toHaveClass("active");
    expect(screen.queryByLabelText("编辑name")).not.toBeInTheDocument();
    expect(onPrimaryFieldClick).not.toHaveBeenCalled();
  });

  it("edits a primary relation field on double click without opening its record", async () => {
    const onPrimaryFieldClick = vi.fn();
    const relation = field("customer", "relation", {
      isPrimary: true,
      config: { targetTableId: "units", multiple: false },
    });
    const { container } = render(<DataGrid {...gridProps({
      fields: [relation],
      records: [record(1, { customer: "unit-1" })],
      relationTargetAccess: { customer: true },
      onPrimaryFieldClick,
    })} />);

    fireEvent.doubleClick(container.querySelector('[data-cell="0:0"]')!);

    expect(await screen.findByRole("combobox", { name: "编辑customer" })).toBeVisible();
    await new Promise((resolve) => window.setTimeout(resolve, 240));
    expect(onPrimaryFieldClick).not.toHaveBeenCalled();
  });

  it("uses the fixed default row height and removes the density control", async () => {
    render(<DataGrid {...gridProps({ density: "comfortable" })} />);
    const options = virtual.useVirtualizer.mock.calls.at(-1)?.[0];
    expect(options.estimateSize(0)).toBe(38);
    await waitFor(() => expect(measure).toHaveBeenCalled());
    expect(screen.getByRole("grid").closest(".data-grid-frame")).not.toHaveAttribute("data-density");
    expect(screen.queryByLabelText("行高")).not.toBeInTheDocument();
  });

  it("keeps column resize local during mousemove and commits the final width once", async () => {
    const onViewConfigChange = vi.fn();
    const viewConfig = {
      filterConjunction: "all" as const,
      hiddenFieldIds: [],
      fieldOrder: [],
      columnWidths: { name: 200 },
      frozenFieldIds: [],
      density: "default" as const,
      searchMode: "results_only" as const,
      fillRules: [],
      groupAggregations: {},
    };
    const { container, rerender } = render(
      <DataGrid {...gridProps({ viewConfig, onViewConfigChange })} />,
    );
    const firstRow = container.querySelector('[data-record-id="record-1"]');
    const handle = screen.getByLabelText("调整name列宽");

    fireEvent.mouseDown(handle, { clientX: 200 });
    fireEvent.mouseMove(window, { clientX: 230 });
    fireEvent.mouseMove(window, { clientX: 260 });
    await waitFor(() => expect(screen.getByRole("columnheader", { name: /name/ })).toHaveStyle({ width: "260px" }));
    expect(onViewConfigChange).not.toHaveBeenCalled();
    expect(container.querySelector('[data-record-id="record-1"]')).toBe(firstRow);

    fireEvent.mouseUp(window, { clientX: 260 });
    expect(onViewConfigChange).toHaveBeenCalledTimes(1);
    expect(onViewConfigChange).toHaveBeenCalledWith({
      ...viewConfig,
      columnWidths: { name: 260 },
    });

    rerender(<DataGrid {...gridProps({
      viewConfig: { ...viewConfig, columnWidths: { name: 260 } },
      onViewConfigChange,
    })} />);
    expect(screen.getByRole("columnheader", { name: /name/ })).toHaveStyle({ width: "260px" });
  });

  it("fits a relation column to visible rows without widening it for offscreen values", () => {
    const context = { font: "", measureText: vi.fn((value: string) => ({ width: value.length * 10 })) };
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(context as unknown as CanvasRenderingContext2D);
    const onViewConfigChange = vi.fn();
    const customer = field("customer", "relation", { name: "客户单位", isPrimary: true });
    const viewConfig = {
      filterConjunction: "all" as const,
      hiddenFieldIds: [],
      fieldOrder: [],
      columnWidths: { customer: 400 },
      frozenFieldIds: [],
      searchMode: "results_only" as const,
      fillRules: [],
      groupAggregations: {},
    };
    const rows = ["甲".repeat(12), "乙".repeat(30), "丙".repeat(50)].map((label, index) => ({
      ...record(index + 1, { customer: `unit-${index + 1}` }),
      relationDisplay: { customer: { accessible: true, values: [{ recordId: `unit-${index + 1}`, label, isDeleted: false }] } },
    }));
    const { rerender } = render(<DataGrid {...gridProps({ fields: [customer], records: rows, total: 3, viewConfig, onViewConfigChange })} />);
    const handle = screen.getByLabelText("调整客户单位列宽");
    Object.defineProperty(screen.getByRole("grid"), "clientHeight", { configurable: true, value: 42 });
    expect(screen.getByText("乙".repeat(30))).toBeInTheDocument();
    expect(screen.queryByText("丙".repeat(50))).not.toBeInTheDocument();

    fireEvent.mouseDown(handle, { clientX: 200 });
    fireEvent.mouseUp(window, { clientX: 200 });
    expect(onViewConfigChange).not.toHaveBeenCalled();
    fireEvent.doubleClick(handle);

    expect(screen.getByRole("columnheader", { name: /客户单位/ })).toHaveStyle({ width: "157px" });
    expect(onViewConfigChange).toHaveBeenCalledExactlyOnceWith({
      ...viewConfig,
      columnWidths: { customer: 157 },
    });
    rerender(<DataGrid {...gridProps({
      fields: [customer],
      records: rows,
      total: 3,
      viewConfig: { ...viewConfig, columnWidths: { customer: 157 } },
      onViewConfigChange,
    })} />);
    expect(screen.getByRole("columnheader", { name: /客户单位/ })).toHaveStyle({ width: "157px" });
    getContext.mockRestore();
  });

  it("keeps grouped summary and record boundaries in sync after resizing a column", async () => {
    const amount = field("amount", "currency", { name: "合同金额" });
    const paid = field("paid", "currency", { name: "已支付金额" });
    const unpaid = field("unpaid", "currency", { name: "未支付金额" });
    const groupedFields = [fields[0]!, amount, paid, unpaid];
    const onViewConfigChange = vi.fn();
    const viewConfig = {
      filterConjunction: "all" as const,
      hiddenFieldIds: [],
      fieldOrder: [],
      columnWidths: { amount: 180, paid: 180, unpaid: 180 },
      frozenFieldIds: [],
      density: "default" as const,
      searchMode: "results_only" as const,
      fillRules: [],
      groupAggregations: { amount: "sum" as const, paid: "sum" as const, unpaid: "sum" as const },
      expandedGroupKeys: [],
    };
    const { container } = render(<DataGrid {...gridProps({
      fields: groupedFields,
      records: [record(1, { name: "标准 A", amount: 100, paid: 80, unpaid: 20 })],
      groups: [{ fieldId: "name", direction: "asc" }],
      viewConfig,
      onViewConfigChange,
    })} />);

    fireEvent.mouseDown(screen.getByLabelText("调整合同金额列宽"), { clientX: 200 });
    fireEvent.mouseUp(window, { clientX: 280 });
    fireEvent.mouseDown(screen.getByLabelText("调整已支付金额列宽"), { clientX: 300 });
    fireEvent.mouseUp(window, { clientX: 400 });
    fireEvent.mouseDown(screen.getByLabelText("调整未支付金额列宽"), { clientX: 500 });
    fireEvent.mouseUp(window, { clientX: 460 });

    expect(screen.getByRole("columnheader", { name: /合同金额/ })).toHaveStyle({ width: "260px" });
    expect(screen.getByRole("columnheader", { name: /已支付金额/ })).toHaveStyle({ width: "280px" });
    expect(screen.getByRole("columnheader", { name: /未支付金额/ })).toHaveStyle({ width: "140px" });
    const groupRow = container.querySelector("[data-group-header]")!;
    expect([...groupRow.querySelectorAll<HTMLElement>(".data-grid-group-column-line")].map((line) => line.style.width))
      .toEqual(["42px", "168px", "260px", "280px", "140px"]);
    expect([...groupRow.querySelectorAll<HTMLElement>(".data-grid-group-summary")].map((summary) => ({
      left: summary.style.left,
      width: summary.style.width,
    }))).toEqual([
      { left: "210px", width: "260px" },
      { left: "470px", width: "280px" },
      { left: "750px", width: "140px" },
    ]);
    expect(container.querySelector(".data-grid-table")).toHaveStyle({ width: "890px" });
    expect(onViewConfigChange).toHaveBeenCalledWith(expect.objectContaining({
      columnWidths: { amount: 260, paid: 280, unpaid: 140 },
    }));

    fireEvent.click(screen.getByRole("button", { name: "展开分组 标准 A" }));
    const dataCells = container.querySelectorAll<HTMLElement>('[data-record-id="record-1"] [role="gridcell"]');
    expect(dataCells[2]).toHaveStyle({ width: "260px" });
    expect(dataCells[3]).toHaveStyle({ width: "280px" });
    expect(dataCells[4]).toHaveStyle({ width: "140px" });
  });

  it("supports Feishu-style local and context-menu group interactions without persistent controls", async () => {
    virtual.useVirtualizer.mockImplementation(({ count }: { count: number }) => ({
      getTotalSize: () => count * 42,
      getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, key: index, size: 42, start: index * 42 })),
      scrollToIndex: vi.fn(),
      measure,
    }));
    const groupedFields = [
      field("customer", "text", { name: "客户单位" }),
      field("amount", "currency", { name: "合同金额" }),
      field("participant", "single_select", {
        name: "参编状态",
        options: [
          { id: "missing", fieldId: "participant", label: "已签合同但未列入参编名单", color: "red", position: 0, isDeleted: false, deletedAt: null, createdAt: "2026-08-08T00:00:00.000Z" },
          { id: "joined", fieldId: "participant", label: "已参编已签合同", color: "green", position: 1, isDeleted: false, deletedAt: null, createdAt: "2026-08-08T00:00:00.000Z" },
        ],
      }),
    ];
    const groupedRecords = [
      record(1, { customer: "客户 A", amount: 100, participant: "missing" }),
      record(2, { customer: "客户 A", amount: 50, participant: "joined" }),
      record(3, { customer: "客户 B", amount: 25, participant: "joined" }),
    ];
    const config = {
      filterConjunction: "all" as const,
      hiddenFieldIds: [],
      fieldOrder: groupedFields.map((item) => item.id),
      columnWidths: {},
      frozenFieldIds: [],
      density: "default" as const,
      searchMode: "results_only" as const,
      fillRules: [{ id: "missing-alert", fieldId: "participant", operator: "is" as const, value: "missing", color: "red" as const }],
      groupAggregations: { amount: "sum" as const },
    };
    const onViewConfigChange = vi.fn();
    const { container, rerender } = render(<DataGrid {...gridProps({
      fields: groupedFields,
      records: groupedRecords,
      groups: [{ fieldId: "customer", direction: "asc" }],
      viewConfig: config,
      onViewConfigChange,
    })} />);

    const group = screen.getByRole("button", { name: "展开分组 客户 A" });
    const groupRow = group.closest("[data-group-header]") as HTMLElement;
    expect(group).toHaveAttribute("aria-expanded", "false");
    expect(within(groupRow).getByRole("button", { name: "分组记录数统计" })).toHaveTextContent(/^2 条$/);
    expect(groupRow).toHaveTextContent("¥150.00");
    expect(groupRow).not.toHaveTextContent("求和");
    expect(groupRow).not.toHaveTextContent("参编单位");
    expect(groupRow).not.toHaveTextContent("已签参编");
    expect(groupRow).not.toHaveTextContent("未签参编");
    expect(groupRow).not.toHaveTextContent("名单外合同");
    expect(container.querySelectorAll("[data-record-id]")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "展开所有" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "收起所有" })).not.toBeInTheDocument();

    fireEvent.click(within(groupRow).getByRole("button", { name: "分组记录数统计" }));
    expect(screen.getByRole("menu", { name: "客户 A 分组统计设置" })).toBeInTheDocument();
    expect(screen.getByRole("menuitemradio", { name: "不展示" })).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("menuitemradio", { name: "记录总数" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "不展示" }));
    rerender(<DataGrid {...gridProps({
      fields: groupedFields,
      records: groupedRecords,
      groups: [{ fieldId: "customer", direction: "asc" }],
      viewConfig: { ...config, showGroupRecordCount: false },
      onViewConfigChange,
    })} />);
    const currentGroupRow = screen.getByRole("button", { name: "展开分组 客户 A" }).closest("[data-group-header]") as HTMLElement;
    const hiddenRecordStat = within(currentGroupRow).getByRole("button", { name: "分组记录数统计" });
    expect(hiddenRecordStat).not.toHaveTextContent("2 条");
    expect(hiddenRecordStat).toHaveClass("is-hidden");
    fireEvent.click(hiddenRecordStat);
    fireEvent.click(screen.getByRole("menuitemradio", { name: "记录总数" }));
    expect(onViewConfigChange).toHaveBeenCalledWith(expect.objectContaining({ showGroupRecordCount: true }));

    fireEvent.click(within(currentGroupRow).getByRole("button", { name: "合同金额分组统计" }));
    expect(screen.getByRole("menuitemradio", { name: "求和" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "不展示" }));
    expect(onViewConfigChange).toHaveBeenCalledWith(expect.objectContaining({
      groupAggregations: { amount: "none" },
    }));
    rerender(<DataGrid {...gridProps({
      fields: groupedFields,
      records: groupedRecords,
      groups: [{ fieldId: "customer", direction: "asc" }],
      viewConfig: { ...config, groupAggregations: { amount: "none" } },
      onViewConfigChange,
    })} />);
    expect(within(screen.getByRole("button", { name: "展开分组 客户 A" }).closest("[data-group-header]") as HTMLElement)
      .getByRole("button", { name: "合同金额分组统计" })).toHaveClass("is-hidden");

    fireEvent.click(screen.getByRole("button", { name: "展开分组 客户 A" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "收起分组 客户 A" })).toHaveAttribute("aria-expanded", "true"));
    expect(screen.getByRole("button", { name: "展开分组 客户 B" })).toHaveAttribute("aria-expanded", "false");
    expect(container.querySelector('[data-record-id="record-1"]')).toHaveClass("row-fill-red");
    fireEvent.click(screen.getByRole("button", { name: "收起分组 客户 A" }));
    expect(screen.getByRole("button", { name: "展开分组 客户 A" })).toHaveAttribute("aria-expanded", "false");

    expect(fireEvent.contextMenu(groupRow, { clientX: 100, clientY: 120 })).toBe(false);
    expect(screen.getByRole("menu", { name: "客户 A 分组操作" })).toHaveFocus();
    fireEvent.click(screen.getByRole("menuitem", { name: "展开此分组" }));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "收起分组 客户 A" })).toHaveAttribute("aria-expanded", "true");

    fireEvent.contextMenu(screen.getByRole("button", { name: "收起分组 客户 A" }).closest("[data-group-header]")!, { clientX: 120, clientY: 140 });
    fireEvent.click(screen.getByRole("menuitem", { name: "收起此分组" }));
    expect(screen.getByRole("button", { name: "展开分组 客户 A" })).toHaveAttribute("aria-expanded", "false");

    fireEvent.contextMenu(screen.getByRole("button", { name: "展开分组 客户 A" }).closest("[data-group-header]")!, { clientX: 120, clientY: 140 });
    fireEvent.click(screen.getByRole("menuitem", { name: "展开所有分组" }));
    expect(screen.getByRole("button", { name: "收起分组 客户 A" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "收起分组 客户 B" })).toHaveAttribute("aria-expanded", "true");

    fireEvent.contextMenu(screen.getByRole("button", { name: "收起分组 客户 A" }).closest("[data-group-header]")!, { clientX: 120, clientY: 140 });
    fireEvent.click(screen.getByRole("menuitem", { name: "收起所有分组" }));
    expect(screen.getByRole("button", { name: "展开分组 客户 A" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: "展开分组 客户 B" })).toHaveAttribute("aria-expanded", "false");
    expect(container.querySelectorAll("[data-record-id]")).toHaveLength(0);
  });

  it("omits participant summaries from grouped headers and reuses compact leaf-column boundaries", () => {
    const participant = field("participant", "single_select", {
      name: "参编状态",
      options: [{ id: "missing", fieldId: "participant", label: "已签合同但未列入参编名单", color: "red", position: 0, isDeleted: false, deletedAt: null, createdAt: "2026-08-08T00:00:00.000Z" }],
    });
    const groupedFields = [field("customer", "text", { name: "客户单位" }), fields[1], participant];
    const { container } = render(<DataGrid {...gridProps({
      fields: groupedFields,
      records: [record(1, { customer: "很长的客户单位名称", count: 1, participant: "missing" })],
      groups: [{ fieldId: "customer", direction: "asc" }],
    })} />);

    const groupRow = container.querySelector("[data-group-header]") as HTMLElement;
    expect(groupRow).not.toHaveTextContent("参编单位");
    expect(groupRow).not.toHaveTextContent("已签参编");
    expect(groupRow).not.toHaveTextContent("未签参编");
    expect(groupRow).not.toHaveTextContent("名单外合同");
    const groupGutter = groupRow.querySelector(".data-grid-group-gutter") as HTMLElement;
    const heading = groupRow.querySelector(".data-grid-group-heading") as HTMLElement;
    expect(groupGutter).toHaveStyle({ width: "42px" });
    expect(groupGutter).toHaveStyle({ position: "sticky", left: "0px" });
    expect(groupGutter).toContainElement(within(groupGutter).getByRole("button", { name: "展开分组 很长的客户单位名称" }));
    expect(heading).toHaveAttribute("data-group-heading-field", "customer");
    expect(heading).toHaveStyle({ left: "42px", width: "168px" });
    expect(heading).not.toContainElement(groupGutter.querySelector(".data-grid-group-toggle"));
    expect(within(heading).getByText("很长的客户单位名称")).toHaveClass("data-grid-group-name");
    expect(within(heading).getByText("很长的客户单位名称")).toHaveStyle({
      whiteSpace: "nowrap",
      overflow: "hidden",
      textOverflow: "clip",
    });
    expect(within(heading).getByRole("button", { name: "分组记录数统计" })).toHaveTextContent(/^1 条$/);
    expect([...groupRow.querySelectorAll<HTMLElement>(".data-grid-group-column-line")].map((line) => line.style.width))
      .toEqual(["42px", "168px", "116px", "132px"]);
  });

  it("does not freeze the primary field unless the current View explicitly requests it", () => {
    const { container } = render(<DataGrid {...gridProps({
      fields,
      records: [record(1, { name: "标准 A", count: 1 })],
      groups: [{ fieldId: "name", direction: "asc" }],
    })} />);

    expect(screen.getByRole("columnheader", { name: /name/ })).not.toHaveClass("sticky");
    expect(container.querySelectorAll(".data-grid-header-cell.sticky")).toHaveLength(1);
    const heading = container.querySelector(".data-grid-group-heading") as HTMLElement;
    expect(heading).toHaveStyle({ left: "42px", width: "168px" });
  });

  it("closes the group context menu and clamps it inside the viewport", () => {
    const { container } = render(<DataGrid {...gridProps({
      groups: [{ fieldId: "name", direction: "asc" }],
    })} />);
    const groupRow = container.querySelector("[data-group-header]")!;

    fireEvent.contextMenu(groupRow, { clientX: window.innerWidth - 1, clientY: window.innerHeight - 1 });
    const menu = screen.getByRole("menu");
    expect(Number.parseFloat(menu.style.left) + 204).toBeLessThanOrEqual(window.innerWidth - 8);
    expect(Number.parseFloat(menu.style.top) + 134).toBeLessThanOrEqual(window.innerHeight - 8);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    fireEvent.contextMenu(groupRow, { clientX: 80, clientY: 80 });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    fireEvent.contextMenu(groupRow, { clientX: 80, clientY: 80 });
    fireEvent.scroll(screen.getByRole("grid"));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("clamps invalid widths and supports multiple sequential resizes", () => {
    expect(clampColumnWidth(Number.NaN, 180)).toBe(180);
    expect(clampColumnWidth(Number.NEGATIVE_INFINITY, 180)).toBe(180);
    expect(clampColumnWidth(-500, 180)).toBe(MIN_COLUMN_WIDTH);
    expect(clampColumnWidth(50_000, 180)).toBe(MAX_COLUMN_WIDTH);

    const onViewConfigChange = vi.fn();
    const viewConfig = {
      filterConjunction: "all" as const,
      hiddenFieldIds: [],
      fieldOrder: [],
      columnWidths: { name: 200, count: 180 },
      frozenFieldIds: [],
      density: "default" as const,
      searchMode: "results_only" as const,
      fillRules: [],
      groupAggregations: {},
    };
    render(<DataGrid {...gridProps({ viewConfig, onViewConfigChange })} />);
    fireEvent.mouseDown(screen.getByLabelText("调整name列宽"), { clientX: 200 });
    fireEvent.mouseUp(window, { clientX: -1000 });
    fireEvent.mouseDown(screen.getByLabelText("调整count列宽"), { clientX: 300 });
    fireEvent.mouseUp(window, { clientX: 2000 });

    expect(onViewConfigChange).toHaveBeenNthCalledWith(1, {
      ...viewConfig,
      columnWidths: { name: MIN_COLUMN_WIDTH, count: 180 },
    });
    expect(onViewConfigChange).toHaveBeenNthCalledWith(2, {
      ...viewConfig,
      columnWidths: { name: MIN_COLUMN_WIDTH, count: MAX_COLUMN_WIDTH },
    });
  });

  it("finishes an active resize when the browser window loses focus", () => {
    const onViewConfigChange = vi.fn();
    const viewConfig = {
      filterConjunction: "all" as const,
      hiddenFieldIds: [],
      fieldOrder: [],
      columnWidths: { name: 200 },
      frozenFieldIds: [],
      density: "default" as const,
      searchMode: "results_only" as const,
      fillRules: [],
      groupAggregations: {},
    };
    render(<DataGrid {...gridProps({ viewConfig, onViewConfigChange })} />);

    fireEvent.mouseDown(screen.getByLabelText("调整name列宽"), { clientX: 200 });
    fireEvent.mouseMove(window, { clientX: 250 });
    fireEvent(window, new Event("blur"));

    expect(onViewConfigChange).toHaveBeenCalledOnce();
    expect(onViewConfigChange).toHaveBeenCalledWith({
      ...viewConfig,
      columnWidths: { name: 250 },
    });
    expect(screen.getByRole("grid").closest(".data-grid-frame")).not.toHaveClass("column-resizing");
  });

  it("enforces view and readonly editability", () => {
    const update = vi.fn(async (item: TableRecordDto) => item);
    const { container, rerender } = render(
      <DataGrid {...gridProps({ permission: "view", onUpdateCell: update })} />,
    );
    fireEvent.doubleClick(container.querySelector('[data-cell="0:0"]')!);
    expect(screen.queryByLabelText("编辑name")).not.toBeInTheDocument();
    rerender(
      <DataGrid
        {...gridProps({
          fields: [field("name", "text", { readonly: true }), fields[1]],
          onUpdateCell: update,
        })}
      />,
    );
    fireEvent.doubleClick(container.querySelector('[data-cell="0:0"]')!);
    expect(screen.queryByLabelText("编辑name")).not.toBeInTheDocument();
  });

  it("edits a cell with Enter, cancels with Escape, and navigates ranges", async () => {
    const { container } = render(<DataGrid {...gridProps()} />);
    const grid = screen.getByRole("grid");
    fireEvent.click(container.querySelector('[data-cell="0:0"]')!);
    fireEvent.keyDown(grid, { key: "ArrowRight" });
    expect(container.querySelector('[data-cell="0:1"]')).toHaveClass("active");
    fireEvent.keyDown(grid, { key: "ArrowDown", shiftKey: true });
    expect(container.querySelectorAll(".selected-range").length).toBeGreaterThan(1);
    fireEvent.keyDown(grid, { key: "Enter" });
    expect(await screen.findByLabelText("编辑count")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByLabelText("编辑count"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByLabelText("编辑count")).not.toBeInTheDocument());
  });

  it("restores grid focus after commit so Enter can edit the same cell again", async () => {
    const update = vi.fn(async (item: TableRecordDto) => item);
    const { container } = render(<DataGrid {...gridProps({ onUpdateCell: update })} />);
    const grid = screen.getByRole("grid");
    fireEvent.click(container.querySelector('[data-cell="0:0"]')!);

    fireEvent.keyDown(grid, { key: "Enter" });
    const editor = await screen.findByLabelText("编辑name");
    fireEvent.change(editor, { target: { value: "Changed" } });
    fireEvent.keyDown(editor, { key: "Enter" });

    await waitFor(() => expect(screen.queryByLabelText("编辑name")).not.toBeInTheDocument());
    await waitFor(() => expect(grid).toHaveFocus());
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ id: "record-1" }),
      expect.objectContaining({ id: "name" }),
      "Changed",
    );

    fireEvent.keyDown(grid, { key: "Enter" });
    expect(await screen.findByLabelText("编辑name")).toHaveFocus();
  });

  it("opens an attachment panel from the selected cell with Enter", () => {
    const attachment = field("attachments", "attachment", {
      config: { multiple: true, maxFiles: 20 },
    });
    const onOpenAttachment = vi.fn();
    const { container } = render(<DataGrid {...gridProps({
      fields: [attachment],
      records: [record(1, { attachments: [] })],
      onOpenAttachment,
    })} />);
    const grid = screen.getByRole("grid");

    fireEvent.click(container.querySelector('[data-cell="0:0"]')!);
    fireEvent.keyDown(grid, { key: "Enter" });

    expect(onOpenAttachment).toHaveBeenCalledWith(
      expect.objectContaining({ id: "record-1" }),
      expect.objectContaining({ id: "attachments", fieldType: "attachment" }),
    );
  });

  it("keeps editor arrow keys local and Escape restores the displayed value", async () => {
    const update = vi.fn(async (item: TableRecordDto) => item);
    const { container } = render(<DataGrid {...gridProps({ onUpdateCell: update })} />);
    fireEvent.doubleClick(container.querySelector('[data-cell="0:0"]')!);
    const editor = await screen.findByLabelText("编辑name");
    fireEvent.change(editor, { target: { value: "Unsaved" } });
    fireEvent.keyDown(editor, { key: "ArrowRight" });
    expect(container.querySelector('[data-cell="0:0"]')).toHaveClass("active");
    expect(container.querySelector('[data-cell="0:1"]')).not.toHaveClass("active");
    fireEvent.keyDown(editor, { key: "Escape" });
    await waitFor(() => expect(screen.queryByLabelText("编辑name")).not.toBeInTheDocument());
    expect(update).not.toHaveBeenCalled();
    expect(container.querySelector('[data-cell="0:0"]')).toHaveTextContent("Row 1");
  });

  it("keeps long-text editing inside the original cell box", async () => {
    const notes = field("notes", "long_text");
    const { container } = render(<DataGrid {...gridProps({
      fields: [notes],
      records: [record(1, { notes: "before" })],
    })} />);
    const cell = container.querySelector('[data-cell="0:0"]') as HTMLElement;
    fireEvent.doubleClick(cell);
    const editor = await screen.findByLabelText("编辑notes");
    const editingCell = container.querySelector('[data-cell="0:0"]') as HTMLElement;
    expect(editingCell).toHaveAttribute("data-editing", "true");
    expect(editingCell).toContainElement(editor);
    expect(editor).toHaveClass("grid-cell-textarea-editor");
    expect(editor).toHaveAttribute("rows", "1");
  });

  it("keeps long-text interactions in the editor and saves before selecting another cell", async () => {
    const update = vi.fn(async (item: TableRecordDto) => item);
    const batchWrite = vi.fn(async () => ({ updated: [], created: [] }));
    const notes = field("notes", "long_text");
    const next = field("next", "text");
    const { container } = render(<DataGrid {...gridProps({
      fields: [notes, next],
      records: [record(1, { notes: "before", next: "other" })],
      onUpdateCell: update,
      onBatchWrite: batchWrite,
    })} />);
    const notesCell = container.querySelector('[data-cell="0:0"]')!;
    const nextCell = container.querySelector('[data-cell="0:1"]')!;

    fireEvent.doubleClick(notesCell);
    const editor = await screen.findByLabelText("编辑notes");
    fireEvent.change(editor, { target: { value: "after" } });
    fireEvent.pointerDown(editor);
    fireEvent.click(editor);
    fireEvent.keyDown(editor, { key: "ArrowLeft" });
    fireEvent.keyDown(editor, { key: "a", ctrlKey: true });

    expect(screen.getByLabelText("编辑notes")).toBe(editor);
    expect(update).not.toHaveBeenCalled();

    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { getData: () => "native editor paste" } });
    editor.dispatchEvent(paste);
    expect(paste.defaultPrevented).toBe(false);
    expect(batchWrite).not.toHaveBeenCalled();

    fireEvent.pointerDown(nextCell);
    fireEvent.click(nextCell);

    await waitFor(() => expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ id: "record-1" }),
      expect.objectContaining({ id: "notes" }),
      "after",
    ));
    await waitFor(() => expect(screen.queryByLabelText("编辑notes")).not.toBeInTheDocument());
    expect(nextCell).toHaveClass("active");
  });

  it("keeps currency input raw until commit", async () => {
    const update = vi.fn(async (item: TableRecordDto) => item);
    const amount = field("amount", "currency", { name: "合同金额" });
    const { container } = render(<DataGrid {...gridProps({
      fields: [amount],
      records: [record(1, { amount: 125000 })],
      onUpdateCell: update,
    })} />);
    fireEvent.doubleClick(container.querySelector('[data-cell="0:0"]')!);
    const editor = await screen.findByLabelText("编辑合同金额");
    expect(editor).toHaveValue("125000");
    fireEvent.change(editor, { target: { value: "1250.5" } });
    expect(editor).toHaveValue("1250.5");
    fireEvent.keyDown(editor, { key: "Enter" });
    await waitFor(() => expect(update).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: "amount" }),
      1250.5,
    ));
  });

  it("commits an empty currency editor as zero", async () => {
    const update = vi.fn(async (item: TableRecordDto) => item);
    const amount = field("amount", "currency", { name: "合同金额" });
    const { container } = render(<DataGrid {...gridProps({
      fields: [amount],
      records: [record(1, { amount: 125000 })],
      onUpdateCell: update,
    })} />);
    fireEvent.doubleClick(container.querySelector('[data-cell="0:0"]')!);
    const editor = await screen.findByLabelText("编辑合同金额");
    fireEvent.change(editor, { target: { value: "" } });
    expect(editor).toHaveValue("");
    fireEvent.keyDown(editor, { key: "Enter" });

    await waitFor(() => expect(update).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: "amount" }),
      0,
    ));
  });

  it("commits an explicit zero currency value without restoring the prior value", async () => {
    const update = vi.fn(async (item: TableRecordDto) => item);
    const amount = field("amount", "currency", { name: "合同金额" });
    const { container } = render(<DataGrid {...gridProps({
      fields: [amount],
      records: [record(1, { amount: 125000 })],
      onUpdateCell: update,
    })} />);
    fireEvent.doubleClick(container.querySelector('[data-cell="0:0"]')!);
    const editor = await screen.findByLabelText("编辑合同金额");
    fireEvent.change(editor, { target: { value: "0" } });
    fireEvent.keyDown(editor, { key: "Enter" });

    await waitFor(() => expect(update).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: "amount" }),
      0,
    ));
  });

  it("does not let a pending blur commit override Escape cancellation", async () => {
    const update = vi.fn(async (item: TableRecordDto) => item);
    const amount = field("amount", "currency", { name: "合同金额" });
    const { container } = render(<DataGrid {...gridProps({
      fields: [amount],
      records: [record(1, { amount: 125000 })],
      onUpdateCell: update,
    })} />);
    fireEvent.doubleClick(container.querySelector('[data-cell="0:0"]')!);
    const editor = await screen.findByLabelText("编辑合同金额");
    fireEvent.change(editor, { target: { value: "1250.5" } });
    fireEvent.blur(editor);
    fireEvent.keyDown(window, { key: "Escape" });

    await waitFor(() => expect(screen.queryByLabelText("编辑合同金额")).not.toBeInTheDocument());
    await new Promise((resolve) => window.setTimeout(resolve, 150));
    expect(update).not.toHaveBeenCalled();
    expect(container.querySelector('[data-cell="0:0"]')).toHaveTextContent("¥125,000.00");
  });

  it("opens a writable text editor on double click", async () => {
    const { container } = render(<DataGrid {...gridProps()} />);
    fireEvent.doubleClick(container.querySelector('[data-cell="0:0"]')!);
    expect(await screen.findByLabelText("编辑name")).toBeInTheDocument();
  });

  it("commits long text when focus leaves the editor", async () => {
    const update = vi.fn(async (item: TableRecordDto) => item);
    const notes = field("notes", "long_text");
    const { container } = render(
      <DataGrid
        {...gridProps({
          fields: [notes],
          records: [record(1, { notes: "before" })],
          onUpdateCell: update,
        })}
      />,
    );
    fireEvent.doubleClick(container.querySelector('[data-cell="0:0"]')!);
    const editor = await screen.findByLabelText("编辑notes");
    fireEvent.change(editor, { target: { value: "after" } });
    fireEvent.blur(editor);
    await waitFor(() => expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ id: "record-1" }),
      expect.objectContaining({ id: "notes" }),
      "after",
    ));
  });

  it("copies a rectangle and submits a 2x2 paste as one batch", async () => {
    const batchWrite = vi.fn(async () => ({ updated: [], created: [] }));
    vi.mocked(navigator.clipboard.readText).mockResolvedValue("Alpha\t10\nBeta\t20");
    const { container } = render(<DataGrid {...gridProps({ onBatchWrite: batchWrite })} />);
    const grid = screen.getByRole("grid");
    fireEvent.click(container.querySelector('[data-cell="0:0"]')!);
    fireEvent.keyDown(grid, { key: "ArrowDown", shiftKey: true });
    fireEvent.keyDown(grid, { key: "ArrowRight", shiftKey: true });
    fireEvent.keyDown(grid, { key: "c", metaKey: true });
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith("Row 1\t1\nRow 2\t2"));
    fireEvent.click(container.querySelector('[data-cell="0:0"]')!);
    fireEvent.keyDown(grid, { key: "v", metaKey: true });
    await waitFor(() =>
      expect(batchWrite).toHaveBeenCalledWith({
        updates: [
          { id: "record-1", version: 1, data: { name: "Alpha", count: 10 } },
          { id: "record-2", version: 1, data: { name: "Beta", count: 20 } },
        ],
      }),
    );
  });

  it("prevents append paste while searching", async () => {
    const onMutationError = vi.fn();
    vi.mocked(navigator.clipboard.readText).mockResolvedValue("Alpha\nBeta");
    const { container } = render(
      <DataGrid
        {...gridProps({
          fields: [fields[0]],
          records: [record(1)],
          total: 1,
          searchActive: true,
          onMutationError,
        })}
      />,
    );
    fireEvent.click(container.querySelector('[data-cell="0:0"]')!);
    fireEvent.keyDown(screen.getByRole("grid"), { key: "v", ctrlKey: true });
    await waitFor(() =>
      expect(onMutationError).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining("搜索状态") }),
        undefined,
        "paste",
      ),
    );
  });

  it("renders loading and empty states", () => {
    const { rerender } = render(<DataGrid {...gridProps({ loading: true })} />);
    expect(screen.getByLabelText("正在加载记录")).toBeInTheDocument();
    rerender(<DataGrid {...gridProps({ records: [], total: 0, searchActive: true })} />);
    expect(screen.getByText("没有匹配记录")).toBeInTheDocument();
  });

  it("按字段 metadata 格式化标准管理表的合同数量和合同金额汇总", () => {
    virtual.useVirtualizer.mockImplementation(({ count }: { count: number }) => ({
      getTotalSize: () => count * 42,
      getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, key: index, size: 42, start: index * 42 })),
      scrollToIndex: vi.fn(),
      measure,
    }));
    const standard = field("standard", "text", { name: "标准名称", isPrimary: true });
    const contractCount = field("contract-count", "number", { name: "合同数量", readonly: true, config: { precision: 0 } });
    const contractAmount = field("contract-amount", "currency", { name: "合同金额", readonly: true, config: { currency: "CNY", precision: 2 } });
    const groupedRecords = [
      record(1, { standard: "标准 A", "contract-count": 1, "contract-amount": 10 }),
      record(2, { standard: "标准 A", "contract-count": 2, "contract-amount": 20 }),
      record(3, { standard: "标准 A", "contract-count": 0, "contract-amount": 30 }),
    ];
    const { container } = render(<DataGrid {...gridProps({
      fields: [standard, contractCount, contractAmount],
      records: groupedRecords,
      total: groupedRecords.length,
      groups: [{ fieldId: standard.id, direction: "asc" }],
      viewConfig: {
        groupAggregations: { [contractCount.id]: "sum", [contractAmount.id]: "sum" },
        expandedGroupKeys: [`${standard.id}:${JSON.stringify("标准 A")}`],
      },
    })} />);

    expect(container.querySelector('[data-cell-id="record-1:contract-count"]')).toHaveTextContent(/^1$/);
    expect(container.querySelector('[data-cell-id="record-2:contract-count"]')).toHaveTextContent(/^2$/);
    expect(container.querySelector('[data-cell-id="record-3:contract-count"]')).toHaveTextContent(/^0$/);

    const countSummary = screen.getByRole("button", { name: "合同数量分组统计" });
    expect(countSummary).toHaveTextContent(/^3$/);
    expect(countSummary).not.toHaveTextContent("¥");
    expect(countSummary).not.toHaveTextContent("3.00");

    const amountSummary = screen.getByRole("button", { name: "合同金额分组统计" });
    expect(amountSummary).toHaveTextContent(/^¥60.00$/);
  });

  it("inserts one group header per contiguous value and keeps frozen offsets stable", () => {
    virtual.useVirtualizer.mockImplementation(({ count }: { count: number }) => ({
      getTotalSize: () => count * 42,
      getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, key: index, size: 42, start: index * 42 })),
      scrollToIndex: vi.fn(),
      measure,
    }));
    const groupedRecords = [
      record(1, { name: "Alpha", count: 1 }),
      record(2, { name: "Alpha", count: 2 }),
      record(3, { name: "Beta", count: 3 }),
    ];
    const { container } = render(<DataGrid {...gridProps({
      records: groupedRecords,
      total: 3,
      groups: [{ fieldId: "name", direction: "asc" }],
      viewConfig: {
        filterConjunction: "all",
        hiddenFieldIds: [],
        fieldOrder: [],
        columnWidths: { name: 200 },
        frozenFieldIds: ["name", "count"],
      },
    })} />);
    expect(screen.getAllByText("Alpha")).toHaveLength(1);
    expect(screen.getAllByText("Beta")).toHaveLength(1);
    expect(container.querySelectorAll("[data-record-id]")).toHaveLength(0);
    fireEvent.contextMenu(container.querySelector("[data-group-header]")!, { clientX: 80, clientY: 80 });
    fireEvent.click(screen.getByRole("menuitem", { name: "展开所有分组" }));
    expect(container.querySelectorAll("[data-record-id]")).toHaveLength(3);
    expect(screen.getByRole("columnheader", { name: /name/ })).toHaveStyle({ left: "42px" });
    expect(screen.getByRole("columnheader", { name: /count/ })).toHaveStyle({ left: "242px" });
  });

  it("renders group headers from hidden Field metadata without rendering the hidden column", () => {
    virtual.useVirtualizer.mockImplementation(({ count }: { count: number }) => ({
      getTotalSize: () => count * 42,
      getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, key: index, size: 42, start: index * 42 })),
      scrollToIndex: vi.fn(),
      measure,
    }));
    render(<DataGrid {...gridProps({
      fields: fields.filter((candidate) => candidate.id !== "name"),
      allFields: fields,
      records: [record(1, { name: "Hidden Group", count: 1 })],
      groups: [{ fieldId: "name", direction: "asc" }],
    })} />);
    expect(screen.getByText("Hidden Group")).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: /name/ })).not.toBeInTheDocument();
  });
});

describe("renderer and editor registries", () => {
  it("registers every Data grid basic editor", () => {
    expect(Object.keys(cellEditorRegistry).sort()).toEqual(
      ["text", "long_text", "number", "currency", "date", "checkbox", "single_select", "multi_select", "relation"].sort(),
    );
  });

  it("renders currency, date, checkbox, select history, multi-select, and relation", () => {
    const options = [
      {
        id: "old",
        fieldId: "status",
        label: "旧状态",
        color: null,
        position: 0,
        createdAt: "2026-08-08T00:00:00.000Z",
        isDeleted: true,
        deletedAt: "2026-08-09T00:00:00.000Z",
      },
      {
        id: "active",
        fieldId: "status",
        label: "处理中",
        color: "blue",
        position: 1,
        createdAt: "2026-08-08T00:00:00.000Z",
        isDeleted: false,
        deletedAt: null,
      },
    ];
    render(
      <div>
        <div>{renderCellValue(field("money", "currency"), 1234.5)}</div>
        <div>{renderCellValue(field("when", "date"), "2026-08-08")}</div>
        <div>{renderCellValue(field("enabled", "checkbox"), false)}</div>
        <div>{renderCellValue(field("status", "single_select", { options }), "old")}</div>
        <div>{renderCellValue(field("tags", "multi_select", { options }), ["active", "missing"])}</div>
        <div>{renderCellValue(field("future", "relation"), ["target"] , { accessible: true, values: [{ recordId: "target", label: "Alpha", isDeleted: false }] })}</div>
      </div>,
    );
    expect(screen.getByText(/1,234\.50/)).toBeInTheDocument();
    expect(screen.getByText("2026/08/08")).toBeInTheDocument();
    expect(screen.getByLabelText("未勾选")).toBeInTheDocument();
    expect(screen.getByText("已删除：旧状态")).toBeInTheDocument();
    expect(screen.getByText("处理中")).toBeInTheDocument();
    expect(screen.getByText(/未知选项/)).toBeInTheDocument();
    expect(screen.getByText("Alpha")).toBeInTheDocument();
    expect(serializeCellValue(
      field("future", "relation"),
      ["target"],
      { accessible: true, values: [
        { recordId: "target", label: "Alpha", isDeleted: false },
        { recordId: "old", label: "Old", isDeleted: true },
      ] },
    )).toBe("Alpha; Old");
    expect(serializeCellValue(
      field("future", "relation"),
      undefined,
      { accessible: false, values: [] },
    )).toBe("");
  });
});

describe("DataGridToolbar", () => {
  it("keeps view users read-only and enables manage deletion", () => {
    const base = {
      search: "",
      total: 12,
      selectedCount: 2,
      refreshing: false,
      onCreate: vi.fn(),
      onDeleteSelected: vi.fn(),
      onRefresh: vi.fn(),
      onSearch: vi.fn(),
    };
    const { rerender } = render(<DataGridToolbar {...base} permission="view" />);
    expect(screen.getByRole("button", { name: /新增记录/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /删除 2/ })).toBeDisabled();
    rerender(<DataGridToolbar {...base} permission="manage" />);
    expect(screen.getByRole("button", { name: /新增记录/ })).toBeEnabled();
    expect(screen.getByRole("button", { name: /删除 2/ })).toBeEnabled();
  });

  it("keeps autosave silent and hides advanced toolbar controls while retaining sort", () => {
    const base = {
      search: "",
      total: 12,
      selectedCount: 0,
      refreshing: false,
      onCreate: vi.fn(),
      onDeleteSelected: vi.fn(),
      onRefresh: vi.fn(),
      onSearch: vi.fn(),
      hasPersonalView: true,
      autoSaveStatus: "idle" as const,
    };
    render(<DataGridToolbar {...base} permission="edit" />);
    expect(screen.queryByText("已保存")).not.toBeInTheDocument();
    expect(screen.queryByText("正在保存")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "字段配置" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "视图配置" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "筛选" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "分组" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "填色" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "排序" })).toBeEnabled();
  });

  it("exposes template and import actions to edit-capable tables", () => {
    const base = {
      search: "",
      total: 0,
      selectedCount: 0,
      refreshing: false,
      onCreate: vi.fn(),
      onDeleteSelected: vi.fn(),
      onRefresh: vi.fn(),
      onSearch: vi.fn(),
      onImport: vi.fn(),
      onExportTemplate: vi.fn(),
      canImport: true,
      canExportTemplate: true,
    };
    render(<DataGridToolbar {...base} permission="edit" />);
    fireEvent.click(screen.getByRole("button", { name: /更多操作/ }));
    expect(screen.getByRole("menuitem", { name: /导出空模板/ })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /导入数据/ })).toBeInTheDocument();
  });
});
