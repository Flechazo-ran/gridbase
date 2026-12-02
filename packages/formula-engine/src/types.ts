import type { FormulaAstNode } from "./ast";

export type FormulaValueType = "null" | "number" | "text" | "boolean" | "date";
export type FormulaResultType = Exclude<FormulaValueType, "null">;

export type FormulaValue =
  | { type: "null"; value: null }
  | { type: "number"; value: number }
  | { type: "text"; value: string }
  | { type: "boolean"; value: boolean }
  | { type: "date"; value: string };

export interface FormulaSourceField {
  id: string;
  fieldType: string;
  name?: string;
}

export interface FormulaTypeCheckContext {
  fields: ReadonlyMap<string, FormulaValueType | string>;
}

export interface FormulaCompiledExpression {
  expression: string;
  ast: FormulaAstNode;
  dependencies: string[];
  resultType: FormulaValueType;
}
