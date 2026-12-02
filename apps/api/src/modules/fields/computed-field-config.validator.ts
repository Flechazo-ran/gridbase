import { HttpStatus, Injectable } from "@nestjs/common";

import type {
  ComputedFieldMeta,
  ComputedResultType,
  RollupAggregation,
} from "@internal-multitable/shared";

import { ApiException } from "../../common/api.exception";
import type { Prisma } from "../../generated/prisma/client";
import type { AuthUserDto } from "../auth/auth.types";
import { PermissionService } from "../permissions/permissions.service";
import { FieldsRepository, type FieldWithDetails } from "./fields.repository";

type ComputedFieldType = "lookup" | "rollup";

interface ResolvedTarget {
  relation: FieldWithDetails;
  target?: FieldWithDetails;
  targetTableId: string;
  multiple: boolean;
  aggregation?: RollupAggregation;
  meta: Omit<ComputedFieldMeta, "accessible">;
}

@Injectable()
export class ComputedFieldConfigValidator {
  constructor(
    private readonly repository: FieldsRepository,
    private readonly permissions: PermissionService,
  ) {}

  async validate(
    tableId: string,
    fieldType: ComputedFieldType,
    input: unknown,
    transaction: Prisma.TransactionClient,
  ): Promise<ComputedFieldMeta> {
    const resolved = await this.resolve(tableId, fieldType, input, transaction);
    return { ...resolved.meta, accessible: true };
  }

  async describe(
    field: FieldWithDetails,
    user?: AuthUserDto,
    transaction?: Prisma.TransactionClient,
  ): Promise<ComputedFieldMeta | undefined> {
    if (field.fieldType !== "lookup" && field.fieldType !== "rollup") return undefined;
    let resolved: ResolvedTarget;
    try {
      resolved = await this.resolve(field.tableId, field.fieldType, field.config, transaction);
    } catch (error: unknown) {
      // A soft-deleted target is a valid historical configuration. Keep the
      // metadata endpoint usable while the computed value resolves to null.
      if (error instanceof ApiException) {
        return { kind: field.fieldType, accessible: false };
      }
      throw error;
    }
    const accessible = !user || user.isAdmin || await this.permissions.canViewTable(user.id, resolved.targetTableId);
    return accessible
      ? { ...resolved.meta, accessible: true }
      : { kind: field.fieldType, accessible: false };
  }

  async assertFormulaResultCompatible(
    field: FieldWithDetails,
    proposedConfig: unknown,
    transaction: Prisma.TransactionClient,
  ): Promise<void> {
    const dependents = (await this.repository.listActiveComputedFields(transaction))
      .filter((candidate) => {
        const config = this.optionalRecord(candidate.config);
        return config?.targetFieldId === field.id;
      });
    if (dependents.length === 0) return;
    const proposed = { ...field, config: proposedConfig } as FieldWithDetails;
    for (const dependent of dependents) {
      const config = this.record(dependent.config, dependent.fieldType as ComputedFieldType);
      try {
        this.targetMeta(proposed, dependent.fieldType as ComputedFieldType, config.aggregation);
      } catch (error: unknown) {
        if (error instanceof ApiException) {
          throw new ApiException(
            HttpStatus.CONFLICT,
            "COMPUTED_DEPENDENCY_INCOMPATIBLE",
            "Formula 结果类型与现有 Lookup/Rollup 字段不兼容",
            {
              fieldId: field.id,
              computedFieldIds: dependents.map((candidate) => candidate.id),
              sourceTableIds: [...new Set(dependents.map((candidate) => candidate.tableId))],
            },
          );
        }
        throw error;
      }
    }
  }

  async resolve(
    tableId: string,
    fieldType: ComputedFieldType,
    input: unknown,
    transaction?: Prisma.TransactionClient,
  ): Promise<ResolvedTarget> {
    const config = this.record(input, fieldType);
    const relationFieldId = config.relationFieldId;
    if (typeof relationFieldId !== "string") throw this.invalid(fieldType, "relationFieldId 不合法");
    const relation = await this.repository.findActiveField(relationFieldId, transaction);
    if (!relation || relation.tableId !== tableId || relation.fieldType !== "relation") {
      throw this.invalid(fieldType, "relationFieldId 必须指向当前数据表的 active Relation 字段", { relationFieldId });
    }
    const relationConfig = this.record(relation.config, fieldType);
    const targetTableId = relationConfig.targetTableId;
    const multiple = relationConfig.multiple;
    if (typeof targetTableId !== "string" || typeof multiple !== "boolean") {
      throw this.invalid(fieldType, "Relation 字段配置不合法", { relationFieldId });
    }

    if (fieldType === "rollup" && config.aggregation === "count") {
      return {
        relation,
        targetTableId,
        multiple,
        aggregation: "count",
        meta: { kind: "rollup", resultType: "number", aggregation: "count", precision: 0 },
      };
    }

    const targetFieldId = config.targetFieldId;
    if (typeof targetFieldId !== "string") throw this.invalid(fieldType, "targetFieldId 不合法");
    const target = await this.repository.findActiveField(targetFieldId, transaction);
    if (!target || target.tableId !== targetTableId) {
      throw this.invalid(fieldType, "targetFieldId 必须指向 Relation 目标表的 active 字段", {
        relationFieldId,
        targetFieldId,
      });
    }
    const targetMeta = this.targetMeta(target, fieldType, config.aggregation);
    return {
      relation,
      target,
      targetTableId,
      multiple,
      aggregation: fieldType === "rollup" ? config.aggregation as RollupAggregation : undefined,
      meta: {
        kind: fieldType,
        resultType: targetMeta.resultType,
        ...(fieldType === "lookup" ? { multiple, targetFieldName: target.name } : {}),
        ...(fieldType === "rollup" ? {
          aggregation: config.aggregation as RollupAggregation,
          targetFieldName: target.name,
        } : {}),
        ...targetMeta.format,
        ...(fieldType === "rollup" && config.aggregation === "count_non_empty" ? { precision: 0 } : {}),
      },
    };
  }

  private targetMeta(
    field: FieldWithDetails,
    kind: ComputedFieldType,
    aggregation: unknown,
  ): { resultType: ComputedResultType; format: Partial<ComputedFieldMeta> } {
    const directTypes: Partial<Record<string, ComputedResultType>> = {
      text: "text",
      long_text: "text",
      number: "number",
      currency: "currency",
      date: "date",
      checkbox: "checkbox",
      single_select: "text",
    };
    const resultType = field.fieldType === "formula"
      ? this.formulaResultType(field, kind)
      : directTypes[field.fieldType];
    if (!resultType) {
      throw this.unsupported(kind, field);
    }
    if (kind === "rollup") {
      const compatible = aggregation === "count_non_empty"
        || ((aggregation === "sum" || aggregation === "average") && (resultType === "number" || resultType === "currency"))
        || ((aggregation === "min" || aggregation === "max") && (resultType === "number" || resultType === "currency" || resultType === "date"));
      if (!compatible) throw this.unsupported(kind, field, aggregation);
      if (aggregation === "count_non_empty") return { resultType: "number", format: { precision: 0 } };
    }
    const config = this.record(field.config, kind);
    if (resultType === "number") {
      return { resultType, format: { precision: typeof config.precision === "number" ? config.precision : 0 } };
    }
    if (resultType === "currency") {
      return {
        resultType,
        format: {
          currency: typeof config.currency === "string" ? config.currency : "CNY",
          precision: typeof config.precision === "number" ? config.precision : 2,
        },
      };
    }
    if (resultType === "date") {
      return {
        resultType,
        format: {
          includeTime: config.includeTime === true,
          format: config.format === "YYYY/MM/DD" ? "YYYY/MM/DD" : "YYYY-MM-DD",
        },
      };
    }
    return { resultType, format: {} };
  }

  private formulaResultType(field: FieldWithDetails, kind: ComputedFieldType): ComputedResultType {
    const config = this.record(field.config, kind);
    const resultType = config.resultType;
    if (resultType === "text" || resultType === "number" || resultType === "currency" || resultType === "date" || resultType === "checkbox") {
      return resultType;
    }
    throw this.unsupported(kind, field);
  }

  private optionalRecord(input: unknown): Record<string, unknown> | undefined {
    return typeof input === "object" && input !== null && !Array.isArray(input)
      ? input as Record<string, unknown>
      : undefined;
  }

  private record(input: unknown, fieldType: ComputedFieldType): Record<string, unknown> {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      throw this.invalid(fieldType, "config 必须是 JSON 对象");
    }
    return input as Record<string, unknown>;
  }

  private unsupported(
    kind: ComputedFieldType,
    field: FieldWithDetails,
    aggregation?: unknown,
  ): ApiException {
    return new ApiException(
      HttpStatus.BAD_REQUEST,
      kind === "lookup" ? "LOOKUP_TARGET_TYPE_NOT_SUPPORTED" : "ROLLUP_TARGET_TYPE_NOT_SUPPORTED",
      kind === "lookup" ? "Lookup 目标字段类型暂不支持" : "Rollup 目标字段类型与汇总方式不兼容",
      { targetFieldId: field.id, targetFieldType: field.fieldType, ...(aggregation ? { aggregation } : {}) },
    );
  }

  private invalid(
    kind: ComputedFieldType,
    reason: string,
    details: Record<string, unknown> = {},
  ): ApiException {
    return new ApiException(
      HttpStatus.BAD_REQUEST,
      kind === "lookup" ? "INVALID_LOOKUP_CONFIG" : "INVALID_ROLLUP_CONFIG",
      kind === "lookup" ? "Lookup 字段配置不合法" : "Rollup 字段配置不合法",
      { reason, ...details },
    );
  }
}
