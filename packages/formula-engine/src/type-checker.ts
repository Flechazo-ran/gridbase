import { formulaError } from "./errors";
import { FORMULA_LIMITS } from "./limits";
import type { FormulaAstNode } from "./ast";
import { extractFieldDependencies } from "./parser";
import type { FormulaResultType, FormulaTypeCheckContext, FormulaValueType } from "./types";

const SUPPORTED_SOURCE_TYPES = new Set(["text", "long_text", "number", "currency", "date", "checkbox", "single_select", "formula"]);

export function sourceFieldType(fieldType: string): FormulaValueType {
  if (!SUPPORTED_SOURCE_TYPES.has(fieldType)) throw formulaError("FORMULA_FIELD_TYPE_NOT_SUPPORTED", "该字段类型不能作为公式输入", { fieldType });
  if (fieldType === "currency") return "number";
  if (fieldType === "checkbox") return "boolean";
  if (fieldType === "single_select") return "text";
  if (fieldType === "long_text") return "text";
  if (fieldType === "formula") return "text";
  return fieldType as FormulaValueType;
}

function compatible(left: FormulaValueType, right: FormulaValueType): boolean {
  return left === "null" || right === "null" || left === right;
}

function merge(left: FormulaValueType, right: FormulaValueType): FormulaValueType {
  if (left === "null") return right;
  if (right === "null") return left;
  if (left === right) return left;
  throw formulaError("FORMULA_TYPE_ERROR", "公式分支类型不兼容");
}

export function inferFormulaType(ast: FormulaAstNode, context: FormulaTypeCheckContext): FormulaValueType {
  const infer = (node: FormulaAstNode): FormulaValueType => {
    switch (node.kind) {
      case "literal": return node.valueType;
      case "field_reference": {
        const declared = context.fields.get(node.fieldId);
        if (declared === undefined) throw formulaError("FORMULA_FIELD_NOT_FOUND", "公式引用的字段不存在", { fieldId: node.fieldId });
        return declared === "text" || declared === "number" || declared === "boolean" || declared === "date" || declared === "null"
          ? declared
          : sourceFieldType(declared);
      }
      case "unary": {
        const type = infer(node.operand);
        if (node.operator === "NOT") {
          if (!compatible(type, "boolean")) throw formulaError("FORMULA_TYPE_ERROR", "NOT 只接受布尔值");
          return "boolean";
        }
        if (!compatible(type, "number")) throw formulaError("FORMULA_TYPE_ERROR", "一元数字运算只接受数字");
        return "number";
      }
      case "binary": return inferBinary(node.operator, infer(node.left), infer(node.right));
      case "function_call": {
        const args = node.args.map(infer);
        return inferFunction(node.name, args);
      }
    }
  };
  return infer(ast);
}

function inferBinary(operator: string, left: FormulaValueType, right: FormulaValueType): FormulaValueType {
  if (["+", "-", "*", "/", "%"].includes(operator)) {
    if (!compatible(left, "number") || !compatible(right, "number")) throw formulaError("FORMULA_TYPE_ERROR", "算术运算只接受数字");
    return "number";
  }
  if (operator === "&") {
    if (!compatible(left, "text") || !compatible(right, "text")) throw formulaError("FORMULA_TYPE_ERROR", "文本拼接只接受文本");
    return "text";
  }
  if (["AND", "OR"].includes(operator)) {
    if (!compatible(left, "boolean") || !compatible(right, "boolean")) throw formulaError("FORMULA_TYPE_ERROR", "布尔运算只接受布尔值");
    return "boolean";
  }
  if (!["=", "!=", ">", ">=", "<", "<="].includes(operator)) throw formulaError("FORMULA_TYPE_ERROR", "未知运算符");
  if (!compatible(left, right)) throw formulaError("FORMULA_TYPE_ERROR", "比较两侧类型不兼容");
  return "boolean";
}

function inferFunction(name: string, args: FormulaValueType[]): FormulaValueType {
  const requireCount = (min: number, max = min): void => {
    if (args.length < min || args.length > max) throw formulaError("FORMULA_ARGUMENT_ERROR", `函数 ${name} 参数数量不正确`);
  };
  const requireType = (types: FormulaValueType[], index: number): void => {
    const actual = args[index];
    if (actual !== undefined && !types.includes(actual) && actual !== "null") throw formulaError("FORMULA_TYPE_ERROR", `函数 ${name} 参数类型不正确`);
  };
  switch (name) {
    case "IF":
      requireCount(3);
      requireType(["boolean"], 0);
      return merge(args[1]!, args[2]!);
    case "COALESCE":
      requireCount(1, FORMULA_LIMITS.maxFunctionArgs);
      return args.reduce((result, value) => merge(result, value), "null" as FormulaValueType);
    case "ROUND":
      requireCount(2); requireType(["number"], 0); requireType(["number"], 1); return "number";
    case "ABS":
      requireCount(1); requireType(["number"], 0); return "number";
    case "MIN":
    case "MAX":
      requireCount(1, FORMULA_LIMITS.maxFunctionArgs); args.forEach((_, index) => requireType(["number"], index)); return "number";
    case "LEN":
    case "LOWER":
    case "UPPER":
      requireCount(1); requireType(["text"], 0); return name === "LEN" ? "number" : "text";
    case "CONCAT":
      requireCount(1, FORMULA_LIMITS.maxFunctionArgs); args.forEach((_, index) => requireType(["text"], index)); return "text";
    default: throw formulaError("FORMULA_UNKNOWN_FUNCTION", `未知公式函数 ${name}`);
  }
}

export function checkFormulaType(ast: FormulaAstNode, context: FormulaTypeCheckContext, resultType: FormulaResultType): FormulaValueType {
  const inferred = inferFormulaType(ast, context);
  if (inferred !== "null" && inferred !== resultType) throw formulaError("FORMULA_TYPE_ERROR", "公式结果类型与字段配置不匹配", { expected: resultType, actual: inferred });
  return inferred;
}

export function formulaDependencies(ast: FormulaAstNode): string[] {
  const dependencies = extractFieldDependencies(ast);
  if (dependencies.length > FORMULA_LIMITS.maxFieldReferences) throw formulaError("FORMULA_TOO_COMPLEX", "公式引用字段数量超过限制", { maxFieldReferences: FORMULA_LIMITS.maxFieldReferences });
  return dependencies;
}
