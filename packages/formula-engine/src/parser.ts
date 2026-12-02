import { formulaError } from "./errors";
import { FORMULA_LIMITS } from "./limits";
import type { FormulaAstNode, FunctionCallNode } from "./ast";
import type { Token } from "./token";
import { tokenize } from "./tokenizer";

const BINARY_PRECEDENCE: Record<string, number> = {
  OR: 1,
  AND: 2,
  "=": 3,
  "!=": 3,
  ">": 3,
  ">=": 3,
  "<": 3,
  "<=": 3,
  "&": 4,
  "+": 5,
  "-": 5,
  "*": 6,
  "/": 6,
  "%": 6,
};
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class FormulaParser {
  private index = 0;
  private depth = 0;

  constructor(private readonly tokens: Token[]) {}

  parse(): FormulaAstNode {
    const result = this.parseExpression(1);
    const token = this.peek();
    if (token.kind !== "eof") this.fail("公式末尾存在多余内容", token);
    return result;
  }

  private parseExpression(minPrecedence: number): FormulaAstNode {
    let left = this.parsePrefix();
    while (true) {
      const token = this.peek();
      const operator = this.operatorValue(token);
      const precedence = operator === undefined ? 0 : BINARY_PRECEDENCE[operator] ?? 0;
      if (precedence < minPrecedence) break;
      this.advance();
      const right = this.parseExpression(precedence + 1);
      left = { kind: "binary", operator: operator as never, left, right };
    }
    return left;
  }

  private parsePrefix(): FormulaAstNode {
    const token = this.peek();
    if (token.kind === "operator" && (token.value === "+" || token.value === "-")) {
      this.advance();
      return { kind: "unary", operator: token.value, operand: this.withDepth(() => this.parsePrefix()) };
    }
    if (token.kind === "identifier" && token.value.toUpperCase() === "NOT") {
      this.advance();
      return { kind: "unary", operator: "NOT", operand: this.withDepth(() => this.parsePrefix()) };
    }
    if (token.kind === "number") {
      this.advance();
      const value = Number(token.value);
      if (!Number.isFinite(value)) this.fail("数字结果必须是有限数值", token);
      return { kind: "literal", value, valueType: "number" };
    }
    if (token.kind === "string") {
      this.advance();
      return { kind: "literal", value: token.value, valueType: "text" };
    }
    if (token.kind === "lparen") {
      this.advance();
      const expression = this.withDepth(() => this.parseExpression(1));
      this.expect("rparen", "缺少右括号");
      return expression;
    }
    if (token.kind === "identifier") {
      this.advance();
      const upper = token.value.toUpperCase();
      if (upper === "TRUE" || upper === "FALSE") return { kind: "literal", value: upper === "TRUE", valueType: "boolean" };
      if (upper === "NULL") return { kind: "literal", value: null, valueType: "null" };
      if (this.peek().kind !== "lparen") this.fail(`未知标识符“${token.value}”`, token, "FORMULA_UNKNOWN_IDENTIFIER");
      return this.parseCall(upper, token);
    }
    this.fail("公式表达式不完整", token);
  }

  private parseCall(name: string, nameToken: Token): FormulaAstNode {
    this.expect("lparen", "函数缺少左括号");
    const args: FormulaAstNode[] = [];
    if (this.peek().kind !== "rparen") {
      while (true) {
        args.push(this.withDepth(() => this.parseExpression(1)));
        if (this.peek().kind !== "comma") break;
        this.advance();
        if (this.peek().kind === "rparen") this.fail("函数参数不能为空", this.peek());
        if (args.length >= FORMULA_LIMITS.maxFunctionArgs) throw formulaError("FORMULA_TOO_COMPLEX", "函数参数数量超过限制", { maxFunctionArgs: FORMULA_LIMITS.maxFunctionArgs });
      }
    }
    this.expect("rparen", "函数缺少右括号");
    if (name === "FIELD") {
      if (args.length !== 1 || args[0]?.kind !== "literal" || args[0].valueType !== "text") this.fail("FIELD 必须接收一个字符串 Field UUID", nameToken, "FORMULA_ARGUMENT_ERROR");
      const fieldId = String(args[0].value);
      if (!UUID_PATTERN.test(fieldId)) this.fail("FIELD 必须接收合法的 Field UUID", nameToken, "FORMULA_ARGUMENT_ERROR");
      return { kind: "field_reference", fieldId };
    }
    return { kind: "function_call", name, args } satisfies FunctionCallNode;
  }

  private operatorValue(token: Token): string | undefined {
    if (token.kind === "operator") return token.value;
    if (token.kind === "identifier") {
      const value = token.value.toUpperCase();
      return value === "AND" || value === "OR" ? value : undefined;
    }
    return undefined;
  }

  private withDepth<T>(operation: () => T): T {
    this.depth += 1;
    if (this.depth > FORMULA_LIMITS.maxAstDepth) throw formulaError("FORMULA_TOO_COMPLEX", "公式 AST 深度超过限制", { maxAstDepth: FORMULA_LIMITS.maxAstDepth });
    try { return operation(); } finally { this.depth -= 1; }
  }

  private peek(): Token { return this.tokens[this.index] ?? this.tokens[this.tokens.length - 1]!; }
  private advance(): Token { const token = this.peek(); this.index += 1; return token; }
  private expect(kind: Token["kind"], message: string): Token { const token = this.peek(); if (token.kind !== kind) this.fail(message, token); return this.advance(); }
  private fail(message: string, token: Token, code: "FORMULA_SYNTAX_ERROR" | "FORMULA_UNKNOWN_IDENTIFIER" | "FORMULA_ARGUMENT_ERROR" = "FORMULA_SYNTAX_ERROR"): never {
    throw formulaError(code, message, { offset: token.offset, line: token.line, column: token.column });
  }
}

export function parseFormula(expression: string): FormulaAstNode {
  return new FormulaParser(tokenize(expression)).parse();
}

export function extractFieldDependencies(ast: FormulaAstNode): string[] {
  const dependencies: string[] = [];
  const visit = (node: FormulaAstNode): void => {
    switch (node.kind) {
      case "field_reference": dependencies.push(node.fieldId); return;
      case "literal": return;
      case "unary": visit(node.operand); return;
      case "binary": visit(node.left); visit(node.right); return;
      case "function_call": node.args.forEach(visit); return;
    }
  };
  visit(ast);
  return [...new Set(dependencies)];
}
