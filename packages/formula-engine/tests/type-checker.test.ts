import { describe, expect, it } from "vitest";

import { checkFormulaType, inferFormulaType, parseFormula } from "../src";

const NUMBER = "00000000-0000-4000-8000-000000000001";
const TEXT = "00000000-0000-4000-8000-000000000002";
const DATE = "00000000-0000-4000-8000-000000000003";
const BOOL = "00000000-0000-4000-8000-000000000004";
const CURRENCY = "00000000-0000-4000-8000-000000000005";
const SINGLE = "00000000-0000-4000-8000-000000000006";
const RELATION = "00000000-0000-4000-8000-000000000007";
const fields = new Map([
  [NUMBER, "number"], [TEXT, "text"], [DATE, "date"], [BOOL, "checkbox"],
  [CURRENCY, "currency"], [SINGLE, "single_select"], [RELATION, "relation"],
]);
const infer = (expression: string) => inferFormulaType(parseFormula(expression), { fields });
const field = (id: string) => `FIELD("${id}")`;

describe("formula static type checker", () => {
  it("accepts compatible arithmetic, text, conditions, dates, and currency", () => {
    expect(infer(`${field(NUMBER)} * ${field(CURRENCY)}`)).toBe("number");
    expect(infer(`${field(TEXT)} & ${field(SINGLE)}`)).toBe("text");
    expect(infer(`LOWER(${field(TEXT)})`)).toBe("text");
    expect(infer(`IF(${field(BOOL)}, "A", "B")`)).toBe("text");
    expect(infer(`COALESCE(NULL, ${field(DATE)})`)).toBe("date");
    expect(checkFormulaType(parseFormula(field(CURRENCY)), { fields }, "number")).toBe("number");
    expect(checkFormulaType(parseFormula(field(DATE)), { fields }, "date")).toBe("date");
  });

  it("rejects incompatible operations and branches", () => {
    for (const input of [
      `${field(NUMBER)} * ${field(TEXT)}`,
      `${field(NUMBER)} & ${field(TEXT)}`,
      `LOWER(${field(NUMBER)})`,
      `IF(${field(NUMBER)}, "A", "B")`,
      `IF(${field(BOOL)}, 1, "B")`,
      `COALESCE(${field(NUMBER)}, ${field(TEXT)})`,
    ]) expect(() => infer(input)).toThrow(expect.objectContaining({ code: "FORMULA_TYPE_ERROR" }));
  });

  it("rejects unsupported, missing, and mismatched result types", () => {
    expect(() => infer(field(RELATION))).toThrow(expect.objectContaining({ code: "FORMULA_FIELD_TYPE_NOT_SUPPORTED" }));
    expect(() => infer('FIELD("00000000-0000-4000-8000-000000000099")')).toThrow(expect.objectContaining({ code: "FORMULA_FIELD_NOT_FOUND" }));
    expect(() => checkFormulaType(parseFormula('"text"'), { fields }, "number")).toThrow(expect.objectContaining({ code: "FORMULA_TYPE_ERROR" }));
  });
});
