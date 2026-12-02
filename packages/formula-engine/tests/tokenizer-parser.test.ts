import { describe, expect, it } from "vitest";

import {
  FormulaEngineError,
  extractFieldDependencies,
  parseFormula,
  tokenize,
} from "../src";

const FIELD_A = "00000000-0000-4000-8000-000000000001";
const FIELD_B = "00000000-0000-4000-8000-000000000002";

describe("formula tokenizer", () => {
  it("tokenizes literals, keywords, functions, operators, and whitespace", () => {
    const tokens = tokenize(`\n  -12.5 + FIELD("${FIELD_A}") & "a\\"b\\n\\t\\\\" AND TRUE OR FALSE != NULL`);
    expect(tokens).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "number", value: "12.5" }),
      expect.objectContaining({ kind: "identifier", value: "FIELD" }),
      expect.objectContaining({ kind: "string", value: FIELD_A }),
      expect.objectContaining({ kind: "string", value: "a\"b\n\t\\" }),
      expect.objectContaining({ kind: "operator", value: "!=" }),
      expect.objectContaining({ kind: "identifier", value: "NULL" }),
    ]));
  });

  it("reports source positions for invalid characters and escapes", () => {
    for (const expression of ["1 + @", '"bad\\r"']) {
      try {
        tokenize(expression);
        throw new Error("expected tokenizer error");
      } catch (error: unknown) {
        expect(error).toBeInstanceOf(FormulaEngineError);
        expect((error as FormulaEngineError).code).toBe("FORMULA_SYNTAX_ERROR");
        expect((error as FormulaEngineError).details).toEqual(expect.objectContaining({ offset: expect.any(Number), line: expect.any(Number), column: expect.any(Number) }));
      }
    }
  });

  it("rejects malformed numeric literals and unterminated strings", () => {
    expect(() => tokenize("1.2.3")).toThrowError(FormulaEngineError);
    expect(() => tokenize('"unterminated')).toThrowError(FormulaEngineError);
  });
});

describe("formula parser", () => {
  it("uses the frozen precedence and parentheses", () => {
    expect(parseFormula("1 + 2 * 3 = 7 AND TRUE OR FALSE")).toMatchObject({
      kind: "binary",
      operator: "OR",
      left: { kind: "binary", operator: "AND" },
    });
    expect(parseFormula("(1 + 2) * 3")).toMatchObject({ kind: "binary", operator: "*", left: { kind: "binary", operator: "+" } });
  });

  it("parses unary expressions and nested function calls", () => {
    expect(parseFormula("NOT FALSE")).toMatchObject({ kind: "unary", operator: "NOT" });
    expect(parseFormula("-ABS(-2)")).toMatchObject({ kind: "unary", operator: "-", operand: { kind: "function_call", name: "ABS" } });
    expect(parseFormula('IF(TRUE, LOWER("A"), UPPER("b"))')).toMatchObject({ kind: "function_call", name: "IF" });
  });

  it("parses UUID Field references and extracts stable unique dependencies", () => {
    const ast = parseFormula(`FIELD("${FIELD_A}") + FIELD("${FIELD_B}") + FIELD("${FIELD_A}")`);
    expect(extractFieldDependencies(ast)).toEqual([FIELD_A, FIELD_B]);
  });

  it("requires a legal UUID string in FIELD", () => {
    for (const input of ["FIELD(1)", 'FIELD("x")', "FIELD()", `FIELD("${FIELD_A}", "${FIELD_B}")`]) {
      expect(() => parseFormula(input)).toThrow(expect.objectContaining({ code: "FORMULA_ARGUMENT_ERROR" }));
    }
  });

  it("rejects missing brackets, extra tokens, and incomplete expressions", () => {
    for (const input of ["(1 + 2", "1 2", "1 +", "IF(TRUE, 1,)", ")1("]) {
      expect(() => parseFormula(input)).toThrowError(FormulaEngineError);
    }
  });
});
