import { Injectable } from "@nestjs/common";

import type {
  ComputedFieldError,
  JsonValue,
  RollupAggregation,
} from "@internal-multitable/shared";

import type { Prisma } from "../../generated/prisma/client";
import type { AuthUserDto } from "../auth/auth.types";
import { FormulaEvaluationService } from "../formulas/formula-evaluation.service";
import { PermissionService } from "../permissions/permissions.service";
import type { RecordField, StoredRecord } from "../records/records.repository";
import { ComputedFieldsRepository } from "./computed-fields.repository";

interface ComputedMaterialization {
  values: Record<string, JsonValue>;
  access: Record<string, boolean>;
  errors: Record<string, ComputedFieldError>;
}

interface Descriptor {
  field: RecordField;
  kind: "lookup" | "rollup";
  relationField: RecordField;
  targetTableId: string;
  targetFieldId?: string;
  aggregation?: RollupAggregation;
  multiple: boolean;
}

type Edge = Awaited<ReturnType<ComputedFieldsRepository["listEdges"]>>[number];

@Injectable()
export class ComputedFieldsService {
  constructor(
    private readonly repository: ComputedFieldsRepository,
    private readonly permissions: PermissionService,
    private readonly formulas: FormulaEvaluationService,
  ) {}

  async materialize(
    records: StoredRecord[],
    fields: RecordField[],
    user: AuthUserDto,
    transaction?: Prisma.TransactionClient,
  ): Promise<Map<string, ComputedMaterialization>> {
    const result = new Map(records.map((record) => [record.id, this.empty()]));
    const computedFields = fields.filter(
      (field) => field.fieldType === "lookup" || field.fieldType === "rollup",
    );
    if (records.length === 0 || computedFields.length === 0) return result;

    const descriptors: Descriptor[] = [];
    for (const field of computedFields) {
      try {
        descriptors.push(this.descriptor(field, fields));
      } catch (error: unknown) {
        for (const record of records) {
          const state = result.get(record.id)!;
          state.access[field.id] = true;
          state.values[field.id] = null;
          state.errors[field.id] = this.runtimeError(field.fieldType as "lookup" | "rollup", error);
        }
      }
    }

    const permissionByTable = new Map<string, boolean>();
    for (const targetTableId of new Set(descriptors.map((descriptor) => descriptor.targetTableId))) {
      permissionByTable.set(
        targetTableId,
        user.isAdmin || await this.permissions.canViewTable(user.id, targetTableId),
      );
    }
    for (const descriptor of descriptors) {
      const accessible = permissionByTable.get(descriptor.targetTableId) === true;
      for (const record of records) {
        const state = result.get(record.id)!;
        state.access[descriptor.field.id] = accessible;
        state.values[descriptor.field.id] = null;
      }
    }

    const accessible = descriptors.filter(
      (descriptor) => permissionByTable.get(descriptor.targetTableId) === true,
    );
    if (accessible.length === 0) return result;
    const relationFieldIds = [...new Set(accessible.map((descriptor) => descriptor.relationField.id))];
    const edges = await this.repository.listEdges(
      records.map((record) => record.id),
      relationFieldIds,
      transaction,
    );
    const targetIds = [...new Set(edges.map((edge) => edge.targetRecordId))];
    const targetTables = [...new Set(accessible.map((descriptor) => descriptor.targetTableId))];
    const [targets, targetFields] = await Promise.all([
      this.repository.findRecords(targetIds, transaction),
      this.repository.listFields(targetTables, transaction),
    ]);
    const targetById = new Map(targets.map((target) => [target.id, target]));
    const targetFieldById = new Map(targetFields.map((field) => [field.id, field]));
    const formulaValues = new Map<string, ReturnType<FormulaEvaluationService["materialize"]>>();
    for (const tableId of targetTables) {
      const tableRecords = targets.filter((target) => target.tableId === tableId && target.deletedAt === null);
      const tableFields = targetFields.filter((field) => field.tableId === tableId);
      formulaValues.set(tableId, this.formulas.materialize(tableRecords, tableFields));
    }

    const edgesBySourceAndField = this.groupEdges(edges);
    for (const descriptor of accessible) {
      const targetField = descriptor.targetFieldId
        ? targetFieldById.get(descriptor.targetFieldId)
        : undefined;
      for (const record of records) {
        const state = result.get(record.id)!;
        try {
          const related = edgesBySourceAndField.get(
            this.edgeKey(record.id, descriptor.relationField.id),
          ) ?? [];
          state.values[descriptor.field.id] = descriptor.kind === "lookup"
            ? this.lookupValue(descriptor, related, targetById, targetField, formulaValues)
            : this.rollupValue(descriptor, related, targetById, targetField, formulaValues);
        } catch (error: unknown) {
          state.values[descriptor.field.id] = null;
          state.errors[descriptor.field.id] = this.runtimeError(descriptor.kind, error);
        }
      }
    }
    return result;
  }

  private descriptor(field: RecordField, fields: RecordField[]): Descriptor {
    const config = this.record(field.config);
    const relationFieldId = config.relationFieldId;
    if (typeof relationFieldId !== "string") throw this.error("COMPUTED_CONFIG_INVALID");
    const relationField = fields.find((candidate) => candidate.id === relationFieldId);
    if (!relationField || relationField.fieldType !== "relation") throw this.error("COMPUTED_RELATION_FIELD_MISSING");
    const relationConfig = this.record(relationField.config);
    if (typeof relationConfig.targetTableId !== "string" || typeof relationConfig.multiple !== "boolean") {
      throw this.error("COMPUTED_RELATION_CONFIG_INVALID");
    }
    if (field.fieldType === "lookup") {
      if (typeof config.targetFieldId !== "string") throw this.error("COMPUTED_TARGET_FIELD_MISSING");
      return {
        field,
        kind: "lookup",
        relationField,
        targetTableId: relationConfig.targetTableId,
        targetFieldId: config.targetFieldId,
        multiple: relationConfig.multiple,
      };
    }
    const aggregation = config.aggregation;
    if (!this.isAggregation(aggregation)) throw this.error("COMPUTED_AGGREGATION_INVALID");
    if (aggregation !== "count" && typeof config.targetFieldId !== "string") {
      throw this.error("COMPUTED_TARGET_FIELD_MISSING");
    }
    return {
      field,
      kind: "rollup",
      relationField,
      targetTableId: relationConfig.targetTableId,
      ...(typeof config.targetFieldId === "string" ? { targetFieldId: config.targetFieldId } : {}),
      aggregation,
      multiple: relationConfig.multiple,
    };
  }

  private lookupValue(
    descriptor: Descriptor,
    edges: Edge[],
    targetById: Map<string, StoredRecord>,
    targetField: RecordField | undefined,
    formulaValues: Map<string, ReturnType<FormulaEvaluationService["materialize"]>>,
  ): JsonValue {
    if (!targetField || targetField.tableId !== descriptor.targetTableId) {
      throw this.error("COMPUTED_TARGET_FIELD_MISSING");
    }
    const values = edges.map((edge) => {
      const target = targetById.get(edge.targetRecordId);
      if (!target || target.deletedAt !== null || target.tableId !== descriptor.targetTableId) return null;
      return this.targetValue(target, targetField, formulaValues);
    });
    return descriptor.multiple ? values : values[0] ?? null;
  }

  private rollupValue(
    descriptor: Descriptor,
    edges: Edge[],
    targetById: Map<string, StoredRecord>,
    targetField: RecordField | undefined,
    formulaValues: Map<string, ReturnType<FormulaEvaluationService["materialize"]>>,
  ): JsonValue {
    const activeTargets = edges.flatMap((edge) => {
      const target = targetById.get(edge.targetRecordId);
      return target && target.deletedAt === null && target.tableId === descriptor.targetTableId
        ? [target]
        : [];
    });
    if (descriptor.aggregation === "count") return activeTargets.length;
    if (!targetField || targetField.tableId !== descriptor.targetTableId) {
      throw this.error("COMPUTED_TARGET_FIELD_MISSING");
    }
    const values = activeTargets
      .map((target) => this.targetValue(target, targetField, formulaValues))
      .filter((value) => !this.blank(value));
    if (descriptor.aggregation === "count_non_empty") return values.length;
    if (values.length === 0) return descriptor.aggregation === "sum" ? 0 : null;
    if (descriptor.aggregation === "sum" || descriptor.aggregation === "average") {
      if (values.some((value) => typeof value !== "number" || !Number.isFinite(value))) {
        throw this.error("COMPUTED_VALUE_TYPE_ERROR");
      }
      const total = (values as number[]).reduce((sum, value) => sum + value, 0);
      return descriptor.aggregation === "sum" ? total : total / values.length;
    }
    if (descriptor.aggregation === "min" || descriptor.aggregation === "max") {
      const comparable = values.map((value) => this.comparable(value));
      const selected = descriptor.aggregation === "min" ? Math.min(...comparable) : Math.max(...comparable);
      return values[comparable.indexOf(selected)] ?? null;
    }
    throw this.error("COMPUTED_AGGREGATION_INVALID");
  }

  private targetValue(
    target: StoredRecord,
    field: RecordField,
    formulaValues: Map<string, ReturnType<FormulaEvaluationService["materialize"]>>,
  ): JsonValue {
    if (field.fieldType === "formula") {
      const materialized = formulaValues.get(target.tableId)?.get(target.id);
      if (materialized?.errors[field.id]) throw this.error("COMPUTED_TARGET_FORMULA_ERROR");
      return materialized?.values[field.id] ?? null;
    }
    const data = this.record(target.data) as Record<string, JsonValue>;
    const value = data[field.id] ?? null;
    if (field.fieldType === "single_select" && typeof value === "string") {
      return field.options.find((option) => option.id === value)?.label ?? null;
    }
    if (value !== null && !this.validScalar(value)) throw this.error("COMPUTED_VALUE_TYPE_ERROR");
    return value;
  }

  private groupEdges(edges: Edge[]): Map<string, Edge[]> {
    const result = new Map<string, Edge[]>();
    for (const edge of edges) {
      const key = this.edgeKey(edge.sourceRecordId, edge.sourceFieldId);
      const bucket = result.get(key) ?? [];
      bucket.push(edge);
      result.set(key, bucket);
    }
    return result;
  }

  private edgeKey(recordId: string, fieldId: string): string {
    return `${recordId}:${fieldId}`;
  }

  private empty(): ComputedMaterialization {
    return {
      values: Object.create(null) as Record<string, JsonValue>,
      access: Object.create(null) as Record<string, boolean>,
      errors: Object.create(null) as Record<string, ComputedFieldError>,
    };
  }

  private record(value: Prisma.JsonValue | unknown): Record<string, unknown> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw this.error("COMPUTED_CONFIG_INVALID");
    }
    return value as Record<string, unknown>;
  }

  private blank(value: JsonValue): boolean {
    return value === null || (typeof value === "string" && value.trim() === "");
  }

  private comparable(value: JsonValue): number {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string") {
      const timestamp = Date.parse(value.length === 10 ? `${value}T00:00:00.000Z` : value);
      if (Number.isFinite(timestamp)) return timestamp;
    }
    throw this.error("COMPUTED_VALUE_TYPE_ERROR");
  }

  private validScalar(value: JsonValue): boolean {
    return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
  }

  private isAggregation(value: unknown): value is RollupAggregation {
    return value === "count" || value === "count_non_empty" || value === "sum" ||
      value === "average" || value === "min" || value === "max";
  }

  private error(code: string): Error & { code: string } {
    return Object.assign(new Error("计算字段运行失败"), { code });
  }

  private runtimeError(kind: "lookup" | "rollup", error: unknown): ComputedFieldError {
    const code = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
      ? error.code
      : "COMPUTED_RUNTIME_ERROR";
    const messages: Record<string, string> = {
      COMPUTED_TARGET_FORMULA_ERROR: "目标公式计算失败",
      COMPUTED_TARGET_FIELD_MISSING: "目标字段不存在或已删除",
      COMPUTED_RELATION_FIELD_MISSING: "关联字段不存在或已删除",
      COMPUTED_VALUE_TYPE_ERROR: "目标值类型不合法",
      COMPUTED_CONFIG_INVALID: "计算字段配置不合法",
      COMPUTED_RELATION_CONFIG_INVALID: "关联字段配置不合法",
      COMPUTED_AGGREGATION_INVALID: "汇总方式不合法",
    };
    return { kind, code, message: messages[code] ?? "计算字段运行失败" };
  }
}
