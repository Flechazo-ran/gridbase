import { formulaError } from "./errors";
import { FORMULA_LIMITS } from "./limits";
import type { FormulaAstNode } from "./ast";
import type { FormulaValue } from "./types";

export type FormulaResolver = (fieldId: string) => FormulaValue;

const nullValue = (): FormulaValue => ({ type: "null", value: null });
const numberValue = (value: number): FormulaValue => {
  if (!Number.isFinite(value)) throw formulaError("FORMULA_TYPE_ERROR", "公式结果不是有限数字");
  return { type: "number", value };
};
const textValue = (value: string): FormulaValue => {
  if (value.length > FORMULA_LIMITS.maxResultStringLength) {
    throw formulaError("FORMULA_RESULT_TOO_LARGE", "公式文本结果过大");
  }
  return { type: "text", value };
};

export function evaluateFormula(ast: FormulaAstNode, resolve: FormulaResolver): FormulaValue {
  let steps = 0;
  const evaluate = (node: FormulaAstNode): FormulaValue => {
    steps += 1;
    if (steps > FORMULA_LIMITS.maxEvaluationSteps) throw formulaError("FORMULA_TOO_COMPLEX", "公式计算步骤超过限制");
    switch (node.kind) {
      case "literal": return { type: node.valueType, value: node.value } as FormulaValue;
      case "field_reference": return resolve(node.fieldId);
      case "unary": {
        const value = evaluate(node.operand);
        if (value.type === "null") return nullValue();
        if (node.operator === "NOT") {
          if (value.type !== "boolean") throw formulaError("FORMULA_TYPE_ERROR", "NOT 只接受布尔值");
          return { type: "boolean", value: !value.value };
        }
        if (value.type !== "number") throw formulaError("FORMULA_TYPE_ERROR", "一元数字运算只接受数字");
        const numeric = value.value;
        if (typeof numeric !== "number") throw formulaError("FORMULA_TYPE_ERROR", "一元数字运算只接受数字");
        return numberValue(node.operator === "-" ? -numeric : numeric);
      }
      case "binary": {
        if (node.operator === "AND" || node.operator === "OR") {
          const left = evaluate(node.left);
          const leftBoolean = booleanValue(left, "布尔运算只接受布尔值");
          if (node.operator === "AND" && !leftBoolean) return { type: "boolean", value: false };
          if (node.operator === "OR" && leftBoolean) return { type: "boolean", value: true };
          return { type: "boolean", value: booleanValue(evaluate(node.right), "布尔运算只接受布尔值") };
        }
        return evaluateBinary(node.operator, evaluate(node.left), evaluate(node.right));
      }
      case "function_call": {
        if (node.name === "IF") {
          if (node.args.length !== 3) throw formulaError("FORMULA_ARGUMENT_ERROR", "函数 IF 参数数量不正确");
          const condition = booleanValue(evaluate(node.args[0]!), "函数 IF 参数类型不正确");
          return evaluate(condition ? node.args[1]! : node.args[2]!);
        }
        if (node.name === "COALESCE") {
          if (node.args.length < 1 || node.args.length > FORMULA_LIMITS.maxFunctionArgs) {
            throw formulaError("FORMULA_ARGUMENT_ERROR", "函数 COALESCE 参数数量不正确");
          }
          for (const argument of node.args) {
            const value = evaluate(argument);
            if (value.type !== "null") return value;
          }
          return nullValue();
        }
        return evaluateFunction(node.name, node.args.map(evaluate));
      }
    }
  };
  const result = evaluate(ast);
  if (result.type === "text") return textValue(String(result.value));
  return result;
}

function booleanValue(value: FormulaValue, message: string): boolean {
  if (value.type === "null") return false;
  if (value.type !== "boolean") throw formulaError("FORMULA_TYPE_ERROR", message);
  return value.value;
}

function evaluateBinary(operator: string, left: FormulaValue, right: FormulaValue): FormulaValue {
  if (operator === "&") {
    const leftText = left.type === "null" ? "" : String(left.value);
    const rightText = right.type === "null" ? "" : String(right.value);
    return textValue(leftText + rightText);
  }
  if (["=", "!=", ">", ">=", "<", "<="].includes(operator)) return compare(operator, left, right);
  if (left.type === "null" || right.type === "null") return nullValue();
  if (left.type !== "number" || right.type !== "number") throw formulaError("FORMULA_TYPE_ERROR", "算术运算只接受数字");
  const l = left.value as number;
  const r = right.value as number;
  if ((operator === "/" || operator === "%") && r === 0) throw formulaError("FORMULA_DIVISION_BY_ZERO", "公式不能除以 0");
  const value = operator === "+" ? l + r : operator === "-" ? l - r : operator === "*" ? l * r : operator === "/" ? l / r : l % r;
  return numberValue(value);
}

function compare(operator: string, left: FormulaValue, right: FormulaValue): FormulaValue {
  if (left.type === "null" || right.type === "null") {
    const equal = left.type === "null" && right.type === "null";
    return { type: "boolean", value: operator === "=" ? equal : operator === "!=" ? !equal : false };
  }
  if (left.type !== right.type && !(left.type === "number" && right.type === "number")) throw formulaError("FORMULA_TYPE_ERROR", "比较两侧类型不兼容");
  const l = left.type === "date" ? Date.parse(String(left.value)) : left.value as string | number | boolean;
  const r = right.type === "date" ? Date.parse(String(right.value)) : right.value as string | number | boolean;
  let value: boolean;
  switch (operator) {
    case "=": value = l === r; break;
    case "!=": value = l !== r; break;
    case ">": value = l > r; break;
    case ">=": value = l >= r; break;
    case "<": value = l < r; break;
    default: value = l <= r;
  }
  return { type: "boolean", value };
}

function evaluateFunction(name: string, args: FormulaValue[]): FormulaValue {
  const expectCount = (min: number, max = min): void => { if (args.length < min || args.length > max) throw formulaError("FORMULA_ARGUMENT_ERROR", `函数 ${name} 参数数量不正确`); };
  const expect = (index: number, type: FormulaValue["type"]): FormulaValue => { const value = args[index] ?? nullValue(); if (value.type !== type && value.type !== "null") throw formulaError("FORMULA_TYPE_ERROR", `函数 ${name} 参数类型不正确`); return value; };
  switch (name) {
    case "ROUND": {
      expectCount(2);
      const value = expect(0, "number");
      const digits = expect(1, "number");
      if (value.type === "null" || digits.type === "null") return nullValue();
      if (value.type !== "number" || digits.type !== "number") {
        throw formulaError("FORMULA_TYPE_ERROR", "函数 ROUND 参数类型不正确");
      }
      const digitCount = digits.value;
      if (!Number.isInteger(digitCount) || digitCount < 0 || digitCount > 10) {
        throw formulaError("FORMULA_ARGUMENT_ERROR", "ROUND 小数位数必须是 0 到 10 的整数");
      }
      const factor = 10 ** digitCount;
      return numberValue(Math.round((value.value as number) * factor) / factor);
    }
    case "ABS": { expectCount(1); const value = expect(0, "number"); return value.type === "null" ? nullValue() : numberValue(Math.abs(value.value as number)); }
    case "MIN":
    case "MAX": { expectCount(1, FORMULA_LIMITS.maxFunctionArgs); if (args.some((value) => value.type === "null")) return nullValue(); const values = args.map((value, index) => { const item = expect(index, "number"); return item.value as number; }); return numberValue(name === "MIN" ? Math.min(...values) : Math.max(...values)); }
    case "LEN": { expectCount(1); const value = expect(0, "text"); return value.type === "null" ? nullValue() : numberValue(String(value.value).length); }
    case "LOWER": { expectCount(1); const value = expect(0, "text"); return value.type === "null" ? nullValue() : textValue(String(value.value).toLowerCase()); }
    case "UPPER": { expectCount(1); const value = expect(0, "text"); return value.type === "null" ? nullValue() : textValue(String(value.value).toUpperCase()); }
    case "CONCAT": expectCount(1, FORMULA_LIMITS.maxFunctionArgs); return textValue(args.map((value) => value.type === "null" ? "" : String(value.value)).join(""));
    default: throw formulaError("FORMULA_UNKNOWN_FUNCTION", `未知公式函数 ${name}`);
  }
}
