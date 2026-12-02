import { HttpStatus, Injectable } from "@nestjs/common";

import {
  checkFormulaType,
  extractFieldDependencies,
  parseFormula,
  type FormulaAstNode,
  type FormulaValueType,
} from "@internal-multitable/formula-engine";
import type { FormulaDependencyDto, FormulaFieldConfig, FormulaResultType } from "@internal-multitable/shared";

import { ApiException } from "../../common/api.exception";
import type { Prisma } from "../../generated/prisma/client";
import { FieldsRepository, type FieldWithDetails } from "../fields/fields.repository";
import { FormulaFieldConfigValidator } from "./formula-field-config.validator";

type DatabaseClient = Prisma.TransactionClient;

export interface ValidatedFormulaConfig {
  config: FormulaFieldConfig;
  ast: FormulaAstNode;
  dependencies: string[];
  dependencyFields: FieldWithDetails[];
}

@Injectable()
export class FormulaMetadataService {
  constructor(
    private readonly fields: FieldsRepository,
    private readonly configValidator: FormulaFieldConfigValidator,
  ) {}

  async validate(
    tableId: string,
    input: unknown,
    currentFieldId: string | undefined,
    transaction: DatabaseClient,
  ): Promise<ValidatedFormulaConfig> {
    await transaction.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${`formula:${tableId}`}, 0))) AS formula_lock`;
    const config = this.configValidator.normalize(input);
    let ast: FormulaAstNode;
    try {
      ast = parseFormula(config.expression);
    } catch (error: unknown) {
      throw this.mapEngineError(error);
    }
    const dependencies = extractFieldDependencies(ast);
    const table = await this.fields.findActiveTable(tableId, transaction);
    if (!table) throw this.error("TABLE_NOT_FOUND", "数据表不存在或已删除", { tableId });
    const activeFields = await this.fields.listActiveFields(tableId, transaction);
    const byId = new Map(activeFields.map((field) => [field.id, field]));
    if (currentFieldId) {
      const current = byId.get(currentFieldId);
      if (!current) {
        const foreign = await this.fields.findActiveField(currentFieldId, transaction);
        if (foreign) throw this.error("FORMULA_FIELD_NOT_IN_TABLE", "待验证的公式字段不属于当前数据表", { fieldId: currentFieldId, tableId });
        throw this.error("FORMULA_FIELD_NOT_FOUND", "待验证的公式字段不存在或已删除", { fieldId: currentFieldId });
      }
      if (current.fieldType !== "formula") {
        throw this.error("INVALID_FORMULA_CONFIG", "fieldId 必须指向现有公式字段", { fieldId: currentFieldId });
      }
      if (dependencies.includes(currentFieldId)) {
        throw this.error("FORMULA_SELF_REFERENCE", "公式不能引用自身", { fieldId: currentFieldId });
      }
    }
    const dependencyFields: FieldWithDetails[] = [];
    for (const fieldId of dependencies) {
      const field = byId.get(fieldId);
      if (!field) {
        const foreign = await this.fields.findActiveField(fieldId, transaction);
        if (foreign) throw this.error("FORMULA_FIELD_NOT_IN_TABLE", "公式只能引用同一数据表字段", { fieldId, tableId });
        throw this.error("FORMULA_FIELD_NOT_FOUND", "公式引用的字段不存在或已删除", { fieldId });
      }
      dependencyFields.push(field);
    }
    const typeMap = new Map<string, FormulaValueType | string>();
    for (const field of activeFields) {
      typeMap.set(field.id, field.fieldType === "formula" ? this.resultType(field.config) : field.fieldType);
    }
    try {
      checkFormulaType(ast, { fields: typeMap }, this.engineResultType(config.resultType));
    } catch (error: unknown) {
      throw this.mapEngineError(error);
    }
    this.assertNoCycle(currentFieldId, config, activeFields);
    return { config, ast, dependencies, dependencyFields };
  }

  async validateReadOnly(
    tableId: string,
    input: unknown,
    currentFieldId: string | undefined,
    transaction: DatabaseClient,
  ): Promise<{ config: FormulaFieldConfig; dependencies: FormulaDependencyDto[] }> {
    const result = await this.validate(tableId, input, currentFieldId, transaction);
    return {
      config: result.config,
      dependencies: result.dependencyFields.map((field) => ({
        fieldId: field.id,
        fieldName: field.name,
        fieldType: field.fieldType as FormulaDependencyDto["fieldType"],
      })),
    };
  }

  resultType(config: Prisma.JsonValue): FormulaFieldConfig["resultType"] {
    const value = this.record(config);
    const resultType = value.resultType;
    if (resultType === "text" || resultType === "number" || resultType === "currency" || resultType === "date" || resultType === "checkbox") return resultType;
    throw this.error("INVALID_FORMULA_CONFIG", "Formula 字段 resultType 不合法");
  }

  private assertNoCycle(
    currentFieldId: string | undefined,
    pendingConfig: FormulaFieldConfig,
    activeFields: FieldWithDetails[],
  ): void {
    const graph = new Map<string, string[]>();
    for (const field of activeFields.filter((candidate) => candidate.fieldType === "formula")) {
      if (field.id === currentFieldId) {
        graph.set(field.id, extractFieldDependencies(parseFormula(pendingConfig.expression)));
        continue;
      }
      try {
        graph.set(field.id, extractFieldDependencies(parseFormula(this.record(field.config).expression as string)));
      } catch {
        graph.set(field.id, []);
      }
    }
    const formulaIds = new Set(graph.keys());
    if (currentFieldId && !graph.has(currentFieldId)) graph.set(currentFieldId, extractFieldDependencies(parseFormula(pendingConfig.expression)));
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const path: string[] = [];
    const visit = (fieldId: string): void => {
      if (visiting.has(fieldId)) {
        const start = path.indexOf(fieldId);
        throw this.error("FORMULA_CYCLE_DETECTED", "检测到公式循环依赖", { fieldIds: [...path.slice(start), fieldId] });
      }
      if (visited.has(fieldId)) return;
      visiting.add(fieldId);
      path.push(fieldId);
      for (const dependency of graph.get(fieldId) ?? []) if (formulaIds.has(dependency) || graph.has(dependency)) visit(dependency);
      path.pop();
      visiting.delete(fieldId);
      visited.add(fieldId);
    };
    for (const fieldId of graph.keys()) visit(fieldId);
  }

  private engineResultType(resultType: FormulaResultType): "text" | "number" | "boolean" | "date" {
    if (resultType === "currency") return "number";
    if (resultType === "checkbox") return "boolean";
    return resultType;
  }

  private record(value: Prisma.JsonValue): Record<string, unknown> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw this.error("INVALID_FORMULA_CONFIG", "Formula config 必须是对象");
    return value as Record<string, unknown>;
  }

  private mapEngineError(error: unknown): ApiException {
    if (error instanceof ApiException) return error;
    if (typeof error === "object" && error !== null && "code" in error && typeof error.code === "string") {
      const details = "details" in error && typeof error.details === "object" && error.details !== null ? error.details as Record<string, unknown> : {};
      const message = error instanceof Error ? error.message : "公式校验失败";
      return this.error(error.code, message, details);
    }
    return this.error("INVALID_FORMULA_CONFIG", "公式校验失败");
  }

  private error(code: string, message: string, details: Record<string, unknown> = {}): ApiException {
    const status = code === "FORMULA_CYCLE_DETECTED"
      ? HttpStatus.CONFLICT
      : code === "TABLE_NOT_FOUND" || code === "FORMULA_FIELD_NOT_FOUND"
        ? HttpStatus.NOT_FOUND
        : HttpStatus.BAD_REQUEST;
    return new ApiException(status, code, message, details);
  }
}
