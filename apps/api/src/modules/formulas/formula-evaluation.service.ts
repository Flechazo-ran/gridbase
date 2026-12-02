import { Injectable } from "@nestjs/common";

import {
  evaluateFormula,
  extractFieldDependencies,
  parseFormula,
  type FormulaAstNode,
  type FormulaValue,
} from "@internal-multitable/formula-engine";
import type { FormulaFieldConfig, FormulaRuntimeError, JsonValue } from "@internal-multitable/shared";

import type { Prisma } from "../../generated/prisma/client";
import type { RecordField, StoredRecord } from "../records/records.repository";

interface CompiledFormulaField {
  field: RecordField;
  config: FormulaFieldConfig;
  ast: FormulaAstNode;
  dependencies: string[];
}

export interface FormulaMaterialization {
  values: Record<string, JsonValue>;
  errors: Record<string, FormulaRuntimeError>;
}

@Injectable()
export class FormulaEvaluationService {
  materialize(records: StoredRecord[], fields: RecordField[]): Map<string, FormulaMaterialization> {
    const compiled = this.compile(fields);
    const order = this.topologicalOrder(compiled);
    const byId = new Map(fields.map((field) => [field.id, field]));
    const result = new Map<string, FormulaMaterialization>();
    for (const record of records) {
      const raw = this.recordData(record.data);
      const values: Record<string, JsonValue> = Object.create(null) as Record<string, JsonValue>;
      const runtimeValues = new Map<string, FormulaValue>();
      const errors: Record<string, FormulaRuntimeError> = Object.create(null) as Record<string, FormulaRuntimeError>;
      for (const formula of order) {
        try {
          const evaluated = evaluateFormula(formula.ast, (fieldId) => {
            const computed = runtimeValues.get(fieldId);
            if (computed) return computed;
            const source = byId.get(fieldId);
            if (!source) return { type: "null", value: null };
            return this.sourceValue(source, raw[fieldId]);
          });
          const normalized = this.resultValue(evaluated, formula.config);
          values[formula.field.id] = normalized;
          runtimeValues.set(formula.field.id, this.runtimeValue(normalized, formula.config));
        } catch (error: unknown) {
          values[formula.field.id] = null;
          runtimeValues.set(formula.field.id, { type: "null", value: null });
          errors[formula.field.id] = this.runtimeError(error);
        }
      }
      result.set(record.id, { values, errors });
    }
    return result;
  }

  compileCount(fields: RecordField[]): number {
    return this.compile(fields).length;
  }

  private compile(fields: RecordField[]): CompiledFormulaField[] {
    return fields
      .filter((field) => field.fieldType === "formula")
      .map((field) => {
        const config = this.config(field.config);
        const ast = parseFormula(config.expression);
        return { field, config, ast, dependencies: extractFieldDependencies(ast) };
      });
  }

  private topologicalOrder(formulas: CompiledFormulaField[]): CompiledFormulaField[] {
    const byId = new Map(formulas.map((formula) => [formula.field.id, formula]));
    const visited = new Set<string>();
    const visiting = new Set<string>();
    const result: CompiledFormulaField[] = [];
    const visit = (formula: CompiledFormulaField): void => {
      if (visited.has(formula.field.id)) return;
      if (visiting.has(formula.field.id)) throw new Error("Formula metadata contains a cycle");
      visiting.add(formula.field.id);
      for (const dependencyId of formula.dependencies) {
        const dependency = byId.get(dependencyId);
        if (dependency) visit(dependency);
      }
      visiting.delete(formula.field.id);
      visited.add(formula.field.id);
      result.push(formula);
    };
    formulas.forEach(visit);
    return result;
  }

  private sourceValue(field: RecordField, value: JsonValue | undefined): FormulaValue {
    if (value === undefined || value === null) return { type: "null", value: null };
    if (field.fieldType === "text" || field.fieldType === "long_text") {
      if (typeof value !== "string") throw this.typeError();
      return { type: "text", value };
    }
    if (field.fieldType === "number" || field.fieldType === "currency") {
      if (typeof value !== "number" || !Number.isFinite(value)) throw this.typeError();
      return { type: "number", value };
    }
    if (field.fieldType === "checkbox") {
      if (typeof value !== "boolean") throw this.typeError();
      return { type: "boolean", value };
    }
    if (field.fieldType === "date") {
      if (typeof value !== "string" || !Number.isFinite(Date.parse(field.config && typeof field.config === "object" && !Array.isArray(field.config) && (field.config as Record<string, unknown>).includeTime === true ? value : `${value}T00:00:00.000Z`))) throw this.typeError();
      return { type: "date", value };
    }
    if (field.fieldType === "single_select") {
      if (typeof value !== "string") throw this.typeError();
      const option = field.options.find((candidate) => candidate.id === value);
      return option ? { type: "text", value: option.label } : { type: "null", value: null };
    }
    throw this.typeError();
  }

  private resultValue(value: FormulaValue, config: FormulaFieldConfig): JsonValue {
    if (value.type === "null") return null;
    if (config.resultType === "date") {
      if (value.type !== "date" || typeof value.value !== "string") throw this.typeError();
      const parsed = new Date(value.value.length === 10 ? `${value.value}T00:00:00.000Z` : value.value);
      if (!Number.isFinite(parsed.getTime())) throw this.typeError();
      return config.includeTime === true ? parsed.toISOString() : parsed.toISOString().slice(0, 10);
    }
    if (config.resultType === "text" && value.type === "text" && typeof value.value === "string") return value.value;
    if ((config.resultType === "number" || config.resultType === "currency") && value.type === "number" && typeof value.value === "number") return value.value;
    if (config.resultType === "checkbox" && value.type === "boolean" && typeof value.value === "boolean") return value.value;
    throw this.typeError();
  }

  private runtimeValue(value: JsonValue, config: FormulaFieldConfig): FormulaValue {
    if (value === null) return { type: "null", value: null };
    if (config.resultType === "currency" || config.resultType === "number") return { type: "number", value: value as number };
    if (config.resultType === "checkbox") return { type: "boolean", value: value as boolean };
    if (config.resultType === "date") return { type: "date", value: value as string };
    return { type: "text", value: value as string };
  }

  private config(value: Prisma.JsonValue): FormulaFieldConfig {
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Invalid Formula config");
    const config = value as Record<string, unknown>;
    if (typeof config.expression !== "string" || typeof config.resultType !== "string") throw new Error("Invalid Formula config");
    return config as unknown as FormulaFieldConfig;
  }

  private recordData(value: Prisma.JsonValue): Record<string, JsonValue> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return Object.create(null) as Record<string, JsonValue>;
    return value as Record<string, JsonValue>;
  }

  private typeError(): Error & { code: string } {
    return Object.assign(new Error("公式运行时字段类型不合法"), { code: "FORMULA_TYPE_ERROR" });
  }

  private runtimeError(error: unknown): FormulaRuntimeError {
    const code = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : "FORMULA_TYPE_ERROR";
    const messages: Record<string, string> = {
      FORMULA_DIVISION_BY_ZERO: "除数不能为 0",
      FORMULA_RESULT_TOO_LARGE: "公式结果过大",
      FORMULA_TOO_COMPLEX: "公式计算复杂度超过限制",
      FORMULA_TYPE_ERROR: "公式计算类型错误",
    };
    return { code, message: messages[code] ?? "公式计算失败" };
  }
}
