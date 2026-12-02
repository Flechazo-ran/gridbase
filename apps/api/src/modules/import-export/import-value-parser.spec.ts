import type { RecordField } from "../records/records.repository";
import type { ImportResolutionContext, ParsedImportCell } from "./import-export.types";
import { ImportValueParser } from "./import-value-parser";

function field(overrides: Partial<RecordField>): RecordField {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    tableId: "22222222-2222-4222-8222-222222222222",
    name: "字段",
    fieldType: "text",
    position: 0,
    required: false,
    readonly: false,
    uniqueValue: false,
    config: {},
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
    options: [],
    ...overrides,
  } as RecordField;
}

function cell(value: ParsedImportCell["value"]): ParsedImportCell {
  return { value, formula: false, merged: false, error: false };
}

const context: ImportResolutionContext = {
  optionsByField: new Map(),
  relationsByField: new Map(),
};

describe("ImportValueParser", () => {
  const parser = new ImportValueParser();

  it.each([
    ["1,234.50", 1234.5],
    ["-10", -10],
    [0, 0],
    [12.5, 12.5],
  ])("parses canonical number input %p", (input, expected) => {
    expect(parser.parse(field({ fieldType: "number", config: { precision: 2 } }), cell(input), context)).toBe(expected);
  });

  it.each(["¥100", "$100", "1.234,56", "abc"])("rejects ambiguous number input %s", (input) => {
    expect(() => parser.parse(field({ fieldType: "currency", config: { precision: 2, currency: "CNY" } }), cell(input), context))
      .toThrow("数值格式不合法");
  });

  it.each([
    [true, true], ["TRUE", true], ["是", true], ["☑", true],
    [false, false], ["FALSE", false], ["否", false], [0, false],
  ])("parses checkbox input %p", (input, expected) => {
    expect(parser.parse(field({ fieldType: "checkbox" }), cell(input), context)).toBe(expected);
  });

  it("resolves select labels and rejects duplicates", () => {
    const selectField = field({ fieldType: "multi_select" });
    const localContext: ImportResolutionContext = {
      ...context,
      optionsByField: new Map([[selectField.id, new Map([["高", "a"], ["低", "b"]])]]),
    };
    expect(parser.parse(selectField, cell("高; 低"), localContext)).toEqual(["a", "b"]);
    expect(() => parser.parse(selectField, cell("高；高"), localContext)).toThrow("重复选项");
  });

  it("rejects ambiguous relation labels", () => {
    const relationField = field({ fieldType: "relation", config: { targetTableId: "target", multiple: false } });
    const localContext: ImportResolutionContext = {
      ...context,
      relationsByField: new Map([[relationField.id, { byNormalizedLabel: new Map([["abc", ["one", "two"]]]) }]]),
    };
    expect(() => parser.parse(relationField, cell("ABC"), localContext)).toThrow("匹配不唯一");
  });

  it("rejects formula and merged cells", () => {
    expect(() => parser.parse(field({}), { ...cell(null), formula: true }, context)).toThrow("Excel 公式");
    expect(() => parser.parse(field({}), { ...cell("x"), merged: true }, context)).toThrow("合并单元格");
  });
});
