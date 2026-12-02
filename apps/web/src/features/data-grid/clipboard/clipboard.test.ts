import { describe, expect, it } from "vitest";

import type { FieldDefinition, FieldType } from "@internal-multitable/shared";

import { parseClipboardMatrix } from "./clipboard-parser";
import { serializeClipboardMatrix } from "./clipboard-serializer";
import {
  parseClipboardCellForField,
  parseRelationClipboardCellForField,
} from "./clipboard-value-parser";

function field(
  fieldType: FieldType,
  overrides: Partial<FieldDefinition> = {},
): FieldDefinition {
  return {
    id: `field-${fieldType}`,
    tableId: "table-id",
    name: fieldType,
    fieldType,
    position: 0,
    required: false,
    readonly: false,
    uniqueValue: false,
    config:
      fieldType === "number"
        ? { precision: 2 }
        : fieldType === "currency"
          ? { currency: "CNY", precision: 2 }
          : fieldType === "date"
            ? { includeTime: false, format: "YYYY/MM/DD" }
            : {},
    isPrimary: false,
    options: [],
    createdAt: "2026-08-08T00:00:00.000Z",
    updatedAt: "2026-08-08T00:00:00.000Z",
    ...overrides,
  };
}

const options = [
  {
    id: "option-active",
    fieldId: "field-single_select",
    label: "处理中",
    color: "blue",
    position: 0,
    createdAt: "2026-08-08T00:00:00.000Z",
    isDeleted: false,
    deletedAt: null,
  },
  {
    id: "option-done",
    fieldId: "field-single_select",
    label: "已完成",
    color: "green",
    position: 1,
    createdAt: "2026-08-08T00:00:00.000Z",
    isDeleted: false,
    deletedAt: null,
  },
  {
    id: "option-deleted",
    fieldId: "field-single_select",
    label: "旧状态",
    color: null,
    position: 2,
    createdAt: "2026-08-08T00:00:00.000Z",
    isDeleted: true,
    deletedAt: "2026-08-09T00:00:00.000Z",
  },
];

describe("clipboard TSV parser and serializer", () => {
  it.each([
    ["one", [["one"]]],
    ["A\t1\nB\t2", [["A", "1"], ["B", "2"]]],
    ["A\t1\r\nB\t2", [["A", "1"], ["B", "2"]]],
    ["A\t1\n", [["A", "1"]]],
    ['"A\tB"\tC', [["A\tB", "C"]]],
    ['"A\nB"\tC', [["A\nB", "C"]]],
    ['"A""B"', [['A"B']]],
    ["A\t\tC", [["A", "", "C"]]],
    ["A\n\nB", [["A"], [""], ["B"]]],
  ])("parses %j", (input, expected) => {
    expect(parseClipboardMatrix(input)).toEqual(expected);
  });

  it("roundtrips text, long text, tabs, quotes, and empty cells", () => {
    const matrix = [["plain", "line 1\nline 2", "a\tb", 'say "yes"', ""]];
    expect(parseClipboardMatrix(serializeClipboardMatrix(matrix))).toEqual(matrix);
  });
});

describe("clipboard field value conversion", () => {
  it("keeps text data and clears blank values", () => {
    expect(parseClipboardCellForField(field("text"), " =cmd|text ")).toBe(" =cmd|text ");
    expect(parseClipboardCellForField(field("long_text"), "line 1\nline 2")).toBe(
      "line 1\nline 2",
    );
    expect(parseClipboardCellForField(field("text"), "   ")).toBeNull();
  });

  it.each([
    ["123", 123],
    ["123.45", 123.45],
    ["1,234.50", 1234.5],
  ])("parses strict number %s", (input, expected) => {
    expect(parseClipboardCellForField(field("number"), input)).toBe(expected);
    expect(parseClipboardCellForField(field("currency"), input)).toBe(expected);
  });

  it.each(["1.234,56", "¥12", "12.345", "one"])("rejects ambiguous number %s", (input) => {
    expect(() => parseClipboardCellForField(field("number"), input)).toThrow();
  });

  it("parses configured dates and rejects ambiguous dates", () => {
    expect(parseClipboardCellForField(field("date"), "2026-08-08")).toBe("2026-08-08");
    expect(parseClipboardCellForField(field("date"), "2026/08/08")).toBe("2026-08-08");
    expect(() => parseClipboardCellForField(field("date"), "08/09/26")).toThrow();
  });

  it.each([
    ["TRUE", true],
    ["false", false],
    ["1", true],
    ["0", false],
    ["是", true],
    ["否", false],
    ["✓", true],
  ])("parses checkbox %s", (input, expected) => {
    expect(parseClipboardCellForField(field("checkbox"), input)).toBe(expected);
  });

  it("maps only active select labels and validates multi-select values", () => {
    const single = field("single_select", { options });
    const multi = field("multi_select", { options });
    expect(parseClipboardCellForField(single, "处理中")).toBe("option-active");
    expect(() => parseClipboardCellForField(single, "旧状态")).toThrow();
    expect(() => parseClipboardCellForField(single, "未知")).toThrow();
    expect(parseClipboardCellForField(multi, "处理中; 已完成")).toEqual([
      "option-active",
      "option-done",
    ]);
    expect(() => parseClipboardCellForField(multi, "处理中; 未知")).toThrow();
    expect(() => parseClipboardCellForField(multi, "处理中; 处理中")).toThrow();
  });

  it("rejects readonly fields and requires async relation resolution", () => {
    expect(() => parseClipboardCellForField(field("text", { readonly: true }), "x")).toThrow(
      "只读字段",
    );
    expect(() => parseClipboardCellForField(field("relation"), "x")).toThrow("解析目标记录");
    expect(() => parseClipboardCellForField(field("formula"), "x")).toThrow("公式字段为只读字段");
    expect(() => parseClipboardCellForField(field("lookup"), "x")).toThrow("计算字段为只读字段");
    expect(() => parseClipboardCellForField(field("rollup"), "x")).toThrow("计算字段为只读字段");
    expect(() => parseClipboardCellForField(field("attachment"), "file.pdf")).toThrow("不能通过粘贴写入");
  });

  it("resolves relation labels exactly and rejects unknown or ambiguous targets", async () => {
    const relation = field("relation", { config: { targetTableId: "target", multiple: false } });
    const multi = field("relation", { config: { targetTableId: "target", multiple: true } });
    const search = async (label: string) => label.toLocaleLowerCase() === "alpha"
      ? [{ recordId: "record-alpha", label: "Alpha", isDeleted: false }]
      : label === "Duplicate"
        ? [
            { recordId: "record-one", label: "Duplicate", isDeleted: false },
            { recordId: "record-two", label: "Duplicate", isDeleted: false },
          ]
        : [];
    await expect(parseRelationClipboardCellForField(relation, "alpha", search)).resolves.toBe("record-alpha");
    await expect(parseRelationClipboardCellForField(multi, "Alpha；alpha", search)).rejects.toThrow("重复标签");
    await expect(parseRelationClipboardCellForField(relation, "Unknown", search)).rejects.toThrow("找不到");
    await expect(parseRelationClipboardCellForField(relation, "Duplicate", search)).rejects.toThrow("不唯一");
  });
});
