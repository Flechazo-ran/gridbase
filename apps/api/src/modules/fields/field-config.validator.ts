import { HttpStatus, Injectable } from "@nestjs/common";

import {
  ROLLUP_AGGREGATIONS,
  type BasicEditableFieldType,
  type RollupAggregation,
} from "@internal-multitable/shared";

import { ApiException } from "../../common/api.exception";
import { FormulaFieldConfigValidator } from "../formulas/formula-field-config.validator";

const DATE_FORMATS = ["YYYY-MM-DD", "YYYY/MM/DD"] as const;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

@Injectable()
export class FieldConfigValidator {
  constructor(private readonly formulaConfig: FormulaFieldConfigValidator) {}

  normalize(
    fieldType: BasicEditableFieldType,
    input: unknown = {},
  ): Record<string, string | number | boolean> {
    const config = this.requireObject(input, fieldType);

    switch (fieldType) {
      case "text":
      case "long_text":
      case "checkbox":
      case "single_select":
      case "multi_select":
        this.rejectUnknown(config, [], fieldType);
        return {};
      case "attachment": {
        this.rejectUnknown(config, ["multiple", "maxFiles"], fieldType);
        const multiple = config.multiple ?? true;
        const maxFiles = config.maxFiles ?? 10;
        if (typeof multiple !== "boolean") {
          throw this.invalid(fieldType, "multiple 必须是布尔值");
        }
        if (!Number.isInteger(maxFiles) || typeof maxFiles !== "number" || maxFiles < 1 || maxFiles > 10) {
          throw this.invalid(fieldType, "maxFiles 必须是 1 到 10 的整数");
        }
        if (!multiple && maxFiles !== 1) {
          throw this.invalid(fieldType, "单文件模式的 maxFiles 必须为 1");
        }
        return { multiple, maxFiles };
      }
      case "relation": {
        this.rejectUnknown(config, ["targetTableId", "multiple"], fieldType);
        const targetTableId = config.targetTableId;
        const multiple = config.multiple ?? false;
        if (typeof targetTableId !== "string" || !UUID_PATTERN.test(targetTableId)) {
          throw this.invalid(fieldType, "targetTableId 必须是有效 UUID");
        }
        if (typeof multiple !== "boolean") {
          throw this.invalid(fieldType, "multiple 必须是布尔值");
        }
        return { targetTableId, multiple };
      }
      case "number": {
        this.rejectUnknown(config, ["precision"], fieldType);
        const precision = config.precision ?? 0;
        if (!Number.isInteger(precision) || typeof precision !== "number" || precision < 0 || precision > 10) {
          throw this.invalid(fieldType, "precision 必须是 0 到 10 的整数");
        }
        return { precision };
      }
      case "currency": {
        this.rejectUnknown(config, ["currency", "precision"], fieldType);
        const currency = config.currency ?? "CNY";
        const precision = config.precision ?? 2;
        if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) {
          throw this.invalid(fieldType, "currency 必须是三个大写英文字母");
        }
        if (!Number.isInteger(precision) || typeof precision !== "number" || precision < 0 || precision > 6) {
          throw this.invalid(fieldType, "precision 必须是 0 到 6 的整数");
        }
        return { currency, precision };
      }
      case "date": {
        this.rejectUnknown(config, ["includeTime", "format"], fieldType);
        const includeTime = config.includeTime ?? false;
        const format = config.format ?? "YYYY-MM-DD";
        if (typeof includeTime !== "boolean") {
          throw this.invalid(fieldType, "includeTime 必须是布尔值");
        }
        if (
          typeof format !== "string" ||
          !DATE_FORMATS.includes(format as (typeof DATE_FORMATS)[number])
        ) {
          throw this.invalid(fieldType, "format 仅支持 YYYY-MM-DD 或 YYYY/MM/DD");
        }
        return { includeTime, format };
      }
      case "formula":
        return this.formulaConfig.normalize(input) as unknown as Record<string, string | number | boolean>;
      case "lookup": {
        this.rejectUnknown(config, ["relationFieldId", "targetFieldId"], fieldType);
        const relationFieldId = config.relationFieldId;
        const targetFieldId = config.targetFieldId;
        if (typeof relationFieldId !== "string" || !UUID_PATTERN.test(relationFieldId)) {
          throw this.invalid(fieldType, "relationFieldId 必须是有效 UUID");
        }
        if (typeof targetFieldId !== "string" || !UUID_PATTERN.test(targetFieldId)) {
          throw this.invalid(fieldType, "targetFieldId 必须是有效 UUID");
        }
        return { relationFieldId, targetFieldId };
      }
      case "rollup": {
        this.rejectUnknown(config, ["relationFieldId", "targetFieldId", "aggregation"], fieldType);
        const relationFieldId = config.relationFieldId;
        const targetFieldId = config.targetFieldId;
        const aggregation = config.aggregation;
        if (typeof relationFieldId !== "string" || !UUID_PATTERN.test(relationFieldId)) {
          throw this.invalid(fieldType, "relationFieldId 必须是有效 UUID");
        }
        if (
          typeof aggregation !== "string" ||
          !ROLLUP_AGGREGATIONS.includes(aggregation as RollupAggregation)
        ) {
          throw this.invalid(fieldType, "aggregation 不受支持");
        }
        if (aggregation === "count") {
          if (targetFieldId !== undefined) {
            throw this.invalid(fieldType, "count 汇总不能配置 targetFieldId");
          }
          return { relationFieldId, aggregation };
        }
        if (typeof targetFieldId !== "string" || !UUID_PATTERN.test(targetFieldId)) {
          throw this.invalid(fieldType, "该汇总方式必须配置有效 targetFieldId");
        }
        return { relationFieldId, targetFieldId, aggregation };
      }
    }
  }

  private requireObject(
    input: unknown,
    fieldType: BasicEditableFieldType,
  ): Record<string, unknown> {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      throw this.invalid(fieldType, "config 必须是 JSON 对象");
    }
    return input as Record<string, unknown>;
  }

  private rejectUnknown(
    config: Record<string, unknown>,
    allowed: string[],
    fieldType: BasicEditableFieldType,
  ): void {
    const unknownKeys = Object.keys(config).filter((key) => !allowed.includes(key));
    if (unknownKeys.length > 0) {
      throw this.invalid(fieldType, "config 包含未知配置项", { unknownKeys });
    }
  }

  private invalid(
    fieldType: BasicEditableFieldType,
    reason: string,
    details: Record<string, unknown> = {},
  ): ApiException {
    return new ApiException(
      HttpStatus.BAD_REQUEST,
      fieldType === "lookup"
        ? "INVALID_LOOKUP_CONFIG"
        : fieldType === "rollup"
          ? "INVALID_ROLLUP_CONFIG"
          : "INVALID_FIELD_CONFIG",
      "字段配置不合法",
      { fieldType, reason, ...details },
    );
  }
}
