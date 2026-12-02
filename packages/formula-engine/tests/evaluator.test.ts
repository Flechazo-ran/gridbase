import { describe, expect, it } from "vitest";

import { evaluateFormula, parseFormula, type FormulaValue } from "../src";

const FIELD_A = "00000000-0000-4000-8000-000000000001";
const number = (value: number): FormulaValue => ({ type: "number", value });
const text = (value: string): FormulaValue => ({ type: "text", value });
const bool = (value: boolean): FormulaValue => ({ type: "boolean", value });
const nil = (): FormulaValue => ({ type: "null", value: null });
const run = (expression: string, value: FormulaValue = nil()) => evaluateFormula(parseFormula(expression), () => value);

describe("formula arithmetic", () => {
  it.each([
    ["1 + 2", number(3)],
    ["2 + 3 * 4", number(14)],
    ["(2 + 3) * 4", number(20)],
    ["10 / 2", number(5)],
    ["10 % 3", number(1)],
    ["-5 + 2", number(-3)],
    ["+5", number(5)],
    ["NULL + 1", nil()],
  ])("evaluates %s", (expression, expected) => expect(run(expression)).toEqual(expected));

  it("rejects division by zero and non-finite results", () => {
    expect(() => run("10 / 0")).toThrow(expect.objectContaining({ code: "FORMULA_DIVISION_BY_ZERO" }));
    expect(() => run("1e308 * 2")).toThrow();
  });
});
describe("formula comparison and boolean semantics", () => {
  it.each([
    ["1 = 1", true], ["1 != 2", true], ["2 > 1", true], ["2 >= 2", true],
    ["1 < 2", true], ["1 <= 1", true], ["TRUE AND FALSE", false], ["TRUE OR FALSE", true],
    ["NOT TRUE", false], ["NULL = NULL", true], ["NULL != NULL", false], ["NULL = 1", false],
    ["NULL != 1", true], ["NULL > 1", false], ['"A" = "A"', true],
  ])("evaluates %s", (expression, expected) => expect(run(expression)).toEqual(bool(expected)));

  it("compares canonical dates by time", () => {
    const ast = parseFormula(`FIELD("${FIELD_A}") > FIELD("00000000-0000-4000-8000-000000000002")`);
    expect(evaluateFormula(ast, (id) => ({ type: "date", value: id === FIELD_A ? "2026-08-10" : "2026-08-09" }))).toEqual(bool(true));
  });

  it("uses explicit NULL-as-false boolean behavior and short circuits", () => {
    expect(run("NULL AND TRUE")).toEqual(bool(false));
    expect(run("NULL OR TRUE")).toEqual(bool(true));
    expect(run("FALSE AND (1 / 0 = 1)")).toEqual(bool(false));
    expect(run("TRUE OR (1 / 0 = 1)")).toEqual(bool(true));
    expect(() => run("1 AND TRUE")).toThrow(expect.objectContaining({ code: "FORMULA_TYPE_ERROR" }));
  });
});

describe("formula functions and text", () => {
  it("supports every Formulas built-in", () => {
    expect(run('IF(TRUE, "yes", "no")')).toEqual(text("yes"));
    expect(run("COALESCE(NULL, NULL, 4)")).toEqual(number(4));
    expect(run("ROUND(10.126, 2)")).toEqual(number(10.13));
    expect(run("ABS(-4)")).toEqual(number(4));
    expect(run("MIN(3, 1, 2)")).toEqual(number(1));
    expect(run("MAX(3, 1, 2)")).toEqual(number(3));
    expect(run('LEN("中文A")')).toEqual(number(3));
    expect(run('LOWER("AbC")')).toEqual(text("abc"));
    expect(run('UPPER("AbC")')).toEqual(text("ABC"));
    expect(run('CONCAT("A", NULL, "B")')).toEqual(text("AB"));
    expect(run('"A" & NULL & "B"')).toEqual(text("AB"));
    expect(run('NULL & "B"')).toEqual(text("B"));
  });

  it("short circuits IF and COALESCE", () => {
    expect(run("IF(TRUE, 1, 1 / 0)")).toEqual(number(1));
    expect(run("COALESCE(2, 1 / 0)")).toEqual(number(2));
  });

  it("handles nested calls and NULL consistently", () => {
    expect(run('UPPER(COALESCE(NULL, LOWER("AbC")))')).toEqual(text("ABC"));
    expect(run("ROUND(NULL, 2)")).toEqual(nil());
    expect(run("MIN(1, NULL)")).toEqual(nil());
  });

  it("rejects bad counts, types, digits, and unknown functions", () => {
    for (const input of ["ABS()", "ABS(1, 2)", 'ROUND("x", 2)', "ROUND(1.2, -1)", "ROUND(1.2, 11)", "ROUND(1.2, 1.5)", "MISSING(1)"]) {
      expect(() => run(input)).toThrow();
    }
  });
});
