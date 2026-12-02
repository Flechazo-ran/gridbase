import "@testing-library/jest-dom/vitest";

import { fireEvent, render, screen } from "@testing-library/react";
import type { FieldDefinition } from "@internal-multitable/shared";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { defaultViewConfig, type EffectiveViewDefinition } from "../view-definition";
import { ViewTools } from "./view-tools";

const api = vi.hoisted(() => ({ relationOptions: vi.fn() }));

vi.mock("../../../services/api-client", () => ({
  fieldsApi: { relationOptions: api.relationOptions },
}));

function field(
  id: string,
  name: string,
  fieldType: FieldDefinition["fieldType"],
  position: number,
): FieldDefinition {
  return {
    id,
    tableId: "table-a",
    name,
    fieldType,
    position,
    required: false,
    readonly: false,
    uniqueValue: false,
    config: fieldType === "date" ? { includeTime: false, format: "YYYY-MM-DD" } : {},
    isPrimary: position === 0,
    options: fieldType === "single_select" || fieldType === "multi_select"
      ? [{ id: `${id}-option`, fieldId: id, label: "选项", color: null, position: 0, createdAt: "2026-08-09T00:00:00.000Z", isDeleted: false, deletedAt: null }]
      : [],
    createdAt: "2026-08-09T00:00:00.000Z",
    updatedAt: "2026-08-09T00:00:00.000Z",
  };
}

const fields = [
  field("field-text", "名称", "text", 0),
  field("field-number", "数量", "number", 1),
  field("field-date", "日期", "date", 2),
  field("field-multi", "标签", "multi_select", 3),
  field("field-relation", "关联", "relation", 4),
  field("field-long", "备注", "long_text", 5),
  field("field-currency", "金额", "currency", 6),
];

function Harness({ initial, open }: { initial: EffectiveViewDefinition; open: "filter" | "sort" | "group" | "fields" }) {
  const [definition, setDefinition] = useState(initial);
  return (
    <>
      <output data-testid="definition">{JSON.stringify(definition)}</output>
      <ViewTools fields={fields} definition={definition} open={open} onClose={vi.fn()} onChange={setDefinition} />
    </>
  );
}

function definition(overrides: Partial<EffectiveViewDefinition> = {}): EffectiveViewDefinition {
  return {
    config: defaultViewConfig(),
    filters: [],
    sorts: [],
    groups: [],
    ...overrides,
  };
}

describe("ViewTools", () => {
  beforeEach(() => {
    api.relationOptions.mockReset();
    api.relationOptions.mockResolvedValue({
      items: [],
      selectedItems: [],
      total: 0,
      limit: 100,
      offset: 0,
    });
  });

  it("switches ALL/ANY and renders the value editor selected by Field type", () => {
    render(<Harness open="filter" initial={definition({
      filters: [{ fieldId: "field-number", operator: "greater_than", value: 10 }],
    })} />);

    expect(screen.getByRole("spinbutton", { name: "数量筛选值" })).toHaveValue("10");
    fireEvent.click(screen.getByText("满足任一条件"));
    expect(screen.getByTestId("definition")).toHaveTextContent('"filterConjunction":"any"');
  });

  it("enforces the shared Sort and Group limits in the builders", () => {
    const fiveSorts = [
      { fieldId: "field-text", direction: "asc" as const },
      { fieldId: "field-number", direction: "asc" as const },
      { fieldId: "field-date", direction: "asc" as const },
      { fieldId: "field-long", direction: "asc" as const },
      { fieldId: "field-currency", direction: "asc" as const },
    ];
    const { unmount } = render(<Harness open="sort" initial={definition({ sorts: fiveSorts })} />);
    expect(screen.getByRole("button", { name: /新增排序/ })).toBeDisabled();
    unmount();

    render(<Harness open="group" initial={definition({ groups: [
      { fieldId: "field-text", direction: "asc" },
      { fieldId: "field-number", direction: "asc" },
    ] })} />);
    expect(screen.getByText("名称")).toBeInTheDocument();
    expect(screen.queryByText("field-text")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /新增分组/ })).toBeDisabled();
  });

  it("keeps hidden Fields manageable and derives a visible frozen prefix", () => {
    render(<Harness open="fields" initial={definition()} />);
    fireEvent.click(screen.getByRole("button", { name: "隐藏数量" }));
    expect(screen.getByTestId("definition")).toHaveTextContent('"hiddenFieldIds":["field-number"]');
    expect(screen.getByText("数量")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "冻结到日期" }));
    expect(screen.getByTestId("definition")).toHaveTextContent(
      '"frozenFieldIds":["field-text","field-date"]',
    );
    fireEvent.click(screen.getByRole("button", { name: "日期上移" }));
    expect(screen.getByTestId("definition")).toHaveTextContent(
      '"fieldOrder":["field-text","field-date","field-number","field-multi","field-relation","field-long","field-currency"]',
    );
  });

  it("labels a saved soft-deleted Relation target without offering it as a new target", async () => {
    api.relationOptions.mockResolvedValue({
      items: [{ recordId: "active-target", label: "有效目标", isDeleted: false }],
      selectedItems: [{ recordId: "deleted-target", label: "旧目标", isDeleted: true }],
      total: 1,
      limit: 100,
      offset: 0,
    });
    render(<Harness open="filter" initial={definition({
      filters: [{
        fieldId: "field-relation",
        operator: "contains_any",
        value: ["deleted-target"],
      }],
    })} />);

    expect(await screen.findByText("已删除记录：旧目标")).toBeInTheDocument();
    expect(api.relationOptions).toHaveBeenCalledWith(
      "field-relation",
      expect.objectContaining({ includeRecordIds: ["deleted-target"] }),
      expect.any(AbortSignal),
    );
  });
});
