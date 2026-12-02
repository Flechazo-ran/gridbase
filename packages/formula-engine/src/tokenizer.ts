import { FORMULA_LIMITS } from "./limits";
import { formulaError } from "./errors";
import type { Token } from "./token";

const OPERATORS = ["!=", ">=", "<=", "+", "-", "*", "/", "%", "&", "=", ">", "<"] as const;

export function tokenize(expression: string): Token[] {
  if (typeof expression !== "string" || expression.length > FORMULA_LIMITS.maxExpressionLength) {
    throw formulaError("FORMULA_TOO_COMPLEX", "公式表达式过长", { maxLength: FORMULA_LIMITS.maxExpressionLength });
  }
  const tokens: Token[] = [];
  let index = 0;
  let line = 1;
  let column = 1;
  const add = (kind: Token["kind"], value: string, offset: number, tokenLine: number, tokenColumn: number) => {
    tokens.push({ kind, value, offset, line: tokenLine, column: tokenColumn });
    if (tokens.length > FORMULA_LIMITS.maxTokens) {
      throw formulaError("FORMULA_TOO_COMPLEX", "公式 Token 数量超过限制", { maxTokens: FORMULA_LIMITS.maxTokens });
    }
  };
  const advance = (count = 1) => {
    for (let step = 0; step < count; step += 1) {
      if (expression[index] === "\n") {
        line += 1;
        column = 1;
      } else {
        column += 1;
      }
      index += 1;
    }
  };

  while (index < expression.length) {
    const current = expression[index]!;
    if (/\s/.test(current)) {
      advance();
      continue;
    }
    const tokenOffset = index;
    const tokenLine = line;
    const tokenColumn = column;
    if (/[0-9]/.test(current) || (current === "." && /[0-9]/.test(expression[index + 1] ?? ""))) {
      const start = index;
      let dots = 0;
      while (index < expression.length) {
        const character = expression[index]!;
        if (character === ".") dots += 1;
        if (!/[0-9.]/.test(character)) break;
        advance();
      }
      const value = expression.slice(start, index);
      if (dots > 1 || value === ".") {
        throw formulaError("FORMULA_SYNTAX_ERROR", "数字字面量不合法", { offset: tokenOffset, line: tokenLine, column: tokenColumn });
      }
      add("number", value, tokenOffset, tokenLine, tokenColumn);
      continue;
    }
    if (current === '"') {
      advance();
      let value = "";
      let closed = false;
      while (index < expression.length) {
        const character = expression[index]!;
        if (character === '"') {
          advance();
          closed = true;
          break;
        }
        if (character === "\\") {
          advance();
          const escaped = expression[index];
          const replacements: Record<string, string> = { '"': '"', "\\": "\\", n: "\n", t: "\t" };
          if (escaped === undefined || replacements[escaped] === undefined) {
            throw formulaError("FORMULA_SYNTAX_ERROR", "字符串转义序列不合法", { offset: index, line, column });
          }
          value += replacements[escaped];
          advance();
          continue;
        }
        value += character;
        advance();
      }
      if (!closed) throw formulaError("FORMULA_SYNTAX_ERROR", "字符串缺少结束引号", { offset: tokenOffset, line: tokenLine, column: tokenColumn });
      add("string", value, tokenOffset, tokenLine, tokenColumn);
      continue;
    }
    if (/[A-Za-z_]/.test(current)) {
      const start = index;
      while (index < expression.length && /[A-Za-z0-9_]/.test(expression[index]!)) advance();
      add("identifier", expression.slice(start, index), tokenOffset, tokenLine, tokenColumn);
      continue;
    }
    if (current === "(") {
      add("lparen", current, tokenOffset, tokenLine, tokenColumn);
      advance();
      continue;
    }
    if (current === ")") {
      add("rparen", current, tokenOffset, tokenLine, tokenColumn);
      advance();
      continue;
    }
    if (current === ",") {
      add("comma", current, tokenOffset, tokenLine, tokenColumn);
      advance();
      continue;
    }
    const operator = OPERATORS.find((candidate) => expression.startsWith(candidate, index));
    if (operator) {
      add("operator", operator, tokenOffset, tokenLine, tokenColumn);
      advance(operator.length);
      continue;
    }
    throw formulaError("FORMULA_SYNTAX_ERROR", `无法识别公式字符“${current}”`, { offset: tokenOffset, line: tokenLine, column: tokenColumn });
  }
  add("eof", "", index, line, column);
  return tokens;
}
