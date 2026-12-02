export * from "./ast";
export * from "./errors";
export * from "./evaluator";
export * from "./limits";
export * from "./parser";
export * from "./token";
export * from "./tokenizer";
export * from "./type-checker";
export * from "./types";
import { parseFormula } from "./parser";
import { formulaDependencies } from "./type-checker";

export const FORMULA_ENGINE_IMPLEMENTATION_STATUS = "implemented" as const;

export function compileFormula(expression: string) {
  const ast = parseFormula(expression);
  return { expression, ast, dependencies: formulaDependencies(ast) };
}
