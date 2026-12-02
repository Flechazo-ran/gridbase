import { describe, expect, it } from "vitest";

import {
  FormulaEngineError,
  evaluateFormula,
  inferFormulaType,
  parseFormula,
  tokenize,
  type FormulaAstNode,
} from "../src";

describe("formula security", () => {
  it.each([
    "process.exit()",
    'require("fs")',
    "globalThis",
    "constructor",
    "__proto__",
    "this",
    "foo.bar",
    'new Function("return 1")',
    'eval("1 + 1")',
    'fetch("https://example.invalid")',
    'import("fs")',
    'FIELD("00000000-0000-4000-8000-000000000001").constructor',
    "<script>",
    "=cmd|calc",
  ])("never executes hostile input: %s", (expression) => {
    expect(() => {
      const ast = parseFormula(expression);
      inferFormulaType(ast, { fields: new Map() });
      evaluateFormula(ast, () => ({ type: "null", value: null }));
    }).toThrow(FormulaEngineError);
  });

  it("does not expose callbacks or member-expression nodes in the AST", () => {
    const ast = parseFormula('CONCAT("safe", " value")');
    expect(JSON.stringify(ast)).not.toMatch(/constructor|prototype|callback|code/);
    expect(JSON.parse(JSON.stringify(ast))).toEqual(ast);
  });
});
describe("formula complexity limits", () => {
  it("rejects expression length, token count, depth, and function argument attacks", () => {
    expect(() => tokenize("1".repeat(4_001))).toThrow(expect.objectContaining({ code: "FORMULA_TOO_COMPLEX" }));
    expect(() => tokenize(`${"1+".repeat(501)}1`)).toThrow(expect.objectContaining({ code: "FORMULA_TOO_COMPLEX" }));
    expect(() => parseFormula(`${"(".repeat(65)}1${")".repeat(65)}`)).toThrow(expect.objectContaining({ code: "FORMULA_TOO_COMPLEX" }));
    expect(() => parseFormula(`CONCAT(${Array.from({ length: 51 }, () => '"x"').join(",")})`)).toThrow(expect.objectContaining({ code: "FORMULA_TOO_COMPLEX" }));
  });

  it("rejects oversized intermediate text results", () => {
    const ast = parseFormula('FIELD("00000000-0000-4000-8000-000000000001") & "x"');
    expect(() => evaluateFormula(ast, () => ({ type: "text", value: "a".repeat(10_000) }))).toThrow(expect.objectContaining({ code: "FORMULA_RESULT_TOO_LARGE" }));
  });

  it("enforces the evaluation step budget on externally supplied ASTs", () => {
    const build = (depth: number): FormulaAstNode => depth === 0
      ? { kind: "literal", value: 1, valueType: "number" }
      : { kind: "binary", operator: "+", left: build(depth - 1), right: build(depth - 1) };
    expect(() => evaluateFormula(build(14), () => ({ type: "null", value: null }))).toThrow(expect.objectContaining({ code: "FORMULA_TOO_COMPLEX" }));
  });

  it("survives a deterministic malformed-input smoke corpus without non-engine crashes", () => {
    for (let index = 0; index < 250; index += 1) {
      const expression = `${index % 3 === 0 ? "(" : ""}${index}+${index % 5 === 0 ? "@" : String(index + 1)}${index % 7 === 0 ? ")" : ""}`;
      try {
        parseFormula(expression);
      } catch (error: unknown) {
        expect(error).toBeInstanceOf(FormulaEngineError);
      }
    }
  });
});
