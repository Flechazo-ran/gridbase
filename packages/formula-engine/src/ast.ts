export interface LiteralNode {
  kind: "literal";
  value: number | string | boolean | null;
  valueType: "number" | "text" | "boolean" | "null";
}

export interface FieldReferenceNode {
  kind: "field_reference";
  fieldId: string;
}

export interface UnaryExpressionNode {
  kind: "unary";
  operator: "+" | "-" | "NOT";
  operand: FormulaAstNode;
}

export interface BinaryExpressionNode {
  kind: "binary";
  operator: "+" | "-" | "*" | "/" | "%" | "&" | "=" | "!=" | ">" | ">=" | "<" | "<=" | "AND" | "OR";
  left: FormulaAstNode;
  right: FormulaAstNode;
}

export interface FunctionCallNode {
  kind: "function_call";
  name: string;
  args: FormulaAstNode[];
}

export type FormulaAstNode = LiteralNode | FieldReferenceNode | UnaryExpressionNode | BinaryExpressionNode | FunctionCallNode;
