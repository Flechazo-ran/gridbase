import "@testing-library/jest-dom/vitest";

import { render, screen } from "@testing-library/react";
import type { FieldDefinition } from "@internal-multitable/shared";
import { describe, expect, it } from "vitest";

import { renderCellValue, serializeCellValue } from "./cell-renderers";
import { participantStatusDisplayLabel } from "../participant-status";

function formula(resultType: string, config: Record<string, unknown> = {}): FieldDefinition {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    tableId: "00000000-0000-4000-8000-000000000002",
    name: "计算字段",
    fieldType: "formula",
    position: 0,
    required: false,
    readonly: true,
    uniqueValue: false,
    config: { resultType, ...config },
    isPrimary: false,
    options: [],
    createdAt: "2026-08-10T00:00:00.000Z",
    updatedAt: "2026-08-10T00:00:00.000Z",
  };
}

function computed(kind: "lookup" | "rollup", resultType: "text" | "number" | "currency" | "date" | "checkbox", multiple = false): FieldDefinition {
  return {
    ...formula(resultType),
    id: `field-${kind}`,
    name: kind,
    fieldType: kind,
    config: { relationFieldId: "relation-id", ...(kind === "lookup" ? { targetFieldId: "target-id" } : { aggregation: "sum", targetFieldId: "target-id" }) },
    computedMeta: { kind, accessible: true, resultType, multiple, ...(resultType === "currency" ? { currency: "CNY", precision: 2 } : {}) },
  };
}

describe("Formula cell renderer", () => {
  it("renders result types through their read-only renderers", () => {
    const cases: Array<[string, unknown, string, Record<string, unknown>]> = [
      ["text", "Hello", "Hello", {}],
      ["number", 12.5, "12.50", { precision: 2 }],
      ["currency", 12.5, "12.50", { currency: "CNY", precision: 2 }],
      ["date", "2026-08-10", "2026-08-10", {}],
    ];
    for (const [resultType, value, expected, config] of cases) {
      const { unmount } = render(<>{renderCellValue(formula(resultType, config), value as never)}</>);
      expect(screen.getByText((content) => content.includes(expected))).toBeInTheDocument();
      unmount();
    }
    render(<>{renderCellValue(formula("checkbox"), true)}</>);
    expect(screen.getByRole("checkbox")).toBeDisabled();
  });

  it("isolates errors and serializes canonical clipboard values", () => {
    const field = formula("number");
    render(<>{renderCellValue(field, null, undefined, { code: "FORMULA_DIVISION_BY_ZERO", message: "除数不能为 0" })}</>);
    expect(screen.getByText("#ERROR!")).toBeInTheDocument();
    expect(serializeCellValue(field, null, undefined, { code: "FORMULA_DIVISION_BY_ZERO", message: "除数不能为 0" })).toBe("#ERROR!");
    expect(serializeCellValue(formula("checkbox"), true)).toBe("TRUE");
    expect(serializeCellValue(formula("currency"), 12.5)).toBe("12.5");
  });
});

describe("Lookup/Rollup cell renderer", () => {
  it("renders scalar formats and compact ordered arrays", () => {
    render(<>{renderCellValue(computed("rollup", "currency"), 12.5)}</>);
    expect(screen.getByText((content) => content.includes("12.50"))).toBeInTheDocument();
    render(<>{renderCellValue(computed("lookup", "text", true), ["A", null, "B", "C"])}</>);
    expect(screen.getByText("+1")).toBeInTheDocument();
    expect(serializeCellValue(computed("lookup", "text", true), ["A", null, "B"])).toBe("A; （空）; B");
    expect(serializeCellValue(computed("lookup", "currency", true), [12.5, 20])).toBe("12.5; 20");
  });

  it("redacts inaccessible values and isolates runtime errors", () => {
    const field = computed("lookup", "text");
    const { rerender } = render(<>{renderCellValue(field, "Secret", undefined, undefined, false)}</>);
    expect(screen.getByText("无权查看")).toBeInTheDocument();
    expect(serializeCellValue(field, "Secret", undefined, undefined, false)).toBe("");
    rerender(<>{renderCellValue(field, null, undefined, undefined, true, { kind: "lookup", code: "COMPUTED_RUNTIME_ERROR", message: "失败" })}</>);
    expect(screen.getByText("#ERROR!")).toBeInTheDocument();
    expect(serializeCellValue(field, null, undefined, undefined, true, { kind: "lookup", code: "COMPUTED_RUNTIME_ERROR", message: "失败" })).toBe("#ERROR!");
  });
});

describe("Attachment cell renderer", () => {
  const attachmentField: FieldDefinition = {
    ...formula("text"),
    id: "field-attachment",
    name: "资料",
    fieldType: "attachment",
    readonly: false,
    config: { multiple: true, maxFiles: 10 },
  };
  const values = [
    { id: "attachment-1", name: "alpha.pdf", mimeType: "application/pdf", size: 100, position: 0, createdAt: "2026-08-10T00:00:00.000Z", available: true },
    { id: "attachment-2", name: "beta.txt", mimeType: "text/plain", size: 20, position: 1, createdAt: "2026-08-10T00:00:00.000Z", available: false },
    { id: "attachment-3", name: "gamma.csv", mimeType: "text/csv", size: 30, position: 2, createdAt: "2026-08-10T00:00:00.000Z", available: true },
  ];

  it("renders a compact attachment summary and filename-only clipboard text", () => {
    render(<>{renderCellValue(attachmentField, values as never)}</>);
    expect(screen.getByText("alpha.pdf")).toHaveClass("grid-attachment-name");
    expect(screen.getByText("+2")).toBeInTheDocument();
    expect(serializeCellValue(attachmentField, values as never)).toBe("alpha.pdf; beta.txt; gamma.csv");
  });
});

describe("Business relation cell renderer", () => {
  it("uses semantic participation status and compacts long relation lists", () => {
    const field: FieldDefinition = {
      ...formula("text"),
      id: "field-participants",
      name: "未签约参编单位",
      fieldType: "relation",
      config: { targetTableId: "units", multiple: true },
    };
    const relationDisplay = {
      accessible: true,
      values: ["甲单位", "乙单位", "丙单位", "丁单位"].map((label, index) => ({
        recordId: `unit-${index}`,
        label,
        isDeleted: false,
      })),
    };

    render(<>{renderCellValue(field, [], relationDisplay)}</>);
    expect(screen.getByText("甲单位")).toHaveClass("warning");
    expect(screen.getByText("乙单位")).toBeInTheDocument();
    expect(screen.getByText("丙单位")).toBeInTheDocument();
    expect(screen.getByText("+ 1")).toHaveClass("grid-relation-more", "warning");
    expect(screen.queryByText("丁单位")).not.toBeInTheDocument();
    expect(serializeCellValue(field, [], relationDisplay)).toBe("甲单位; 乙单位; 丙单位; 丁单位");
  });

  it("keeps the full relation display name on the shrinkable chip for hover preview", () => {
    const field: FieldDefinition = {
      ...formula("text"),
      id: "field-standard",
      name: "标准名称",
      fieldType: "relation",
      config: { targetTableId: "standards", multiple: false },
    };
    const label = "工程阶段数字化三维工厂模型中电气和仪表对象的表示";

    const { container } = render(
      <div className="grid-data-cell-inner">
        <span className="grid-cell-rendered-value">
          {renderCellValue(field, [], {
            accessible: true,
            values: [{ recordId: "standard-1", label, isDeleted: false }],
          })}
        </span>
      </div>,
    );

    const chip = container.querySelector(".grid-relation-chip");
    expect(chip).toHaveTextContent(label);
    expect(chip).toHaveClass("grid-relation-chip");
    expect(container.querySelector(".grid-relation-list")).toHaveClass("grid-relation-list");
  });
});

describe("Participation status cell renderer", () => {
  const field: FieldDefinition = {
    ...formula("text"),
    id: "field-participant-status",
    name: "参编状态",
    fieldType: "single_select",
    readonly: true,
    options: [
      { id: "signed", fieldId: "field-participant-status", label: "已参编已签合同", color: "green", position: 0, isDeleted: false, deletedAt: null, createdAt: "2026-08-10T00:00:00.000Z" },
      { id: "unsigned", fieldId: "field-participant-status", label: "已参编未签合同", color: "gold", position: 1, isDeleted: false, deletedAt: null, createdAt: "2026-08-10T00:00:00.000Z" },
      { id: "outside", fieldId: "field-participant-status", label: "已签合同但未列入参编名单", color: "red", position: 2, isDeleted: false, deletedAt: null, createdAt: "2026-08-10T00:00:00.000Z" },
    ],
  };

  it("uses compact icon-backed labels and semantic tones without changing canonical filter values", () => {
    const { container, rerender } = render(<>{renderCellValue(field, "signed")}</>);
    expect(screen.getByText("已参编已签")).toHaveClass("status-success");
    expect(container.querySelector(".participant-status-icon .anticon-check-circle")).toBeInTheDocument();
    expect(container.querySelector(".ant-tag")).toHaveAttribute("title", "已参编已签合同");
    expect(serializeCellValue(field, "signed")).toBe("已参编已签合同");
    rerender(<>{renderCellValue(field, "unsigned")}</>);
    expect(screen.getByText("已参编未签")).toHaveClass("status-warning");
    expect(container.querySelector(".participant-status-icon .anticon-clock-circle")).toBeInTheDocument();
    rerender(<>{renderCellValue(field, "outside")}</>);
    expect(screen.getByText("已签未参编")).toHaveClass("status-danger");
    expect(container.querySelector(".participant-status-icon .anticon-warning")).toBeInTheDocument();
    expect(participantStatusDisplayLabel("已签合同但未列入参编名单")).toBe("已签未参编");
  });
});
