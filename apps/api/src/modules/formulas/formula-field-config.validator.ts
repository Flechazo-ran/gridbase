import { HttpStatus, Injectable } from "@nestjs/common";

import { FORMULA_RESULT_TYPES, type FormulaFieldConfig, type FormulaResultType } from "@internal-multitable/shared";
import { FORMULA_LIMITS } from "@internal-multitable/formula-engine";

import { ApiException } from "../../common/api.exception";

const DATE_FORMATS = ["YYYY-MM-DD", "YYYY/MM/DD"] as const;
const CONFIG_KEYS = new Set(["expression", "resultType", "precision", "currency", "includeTime", "format"]);

@Injectable()
export class FormulaFieldConfigValidator {
  normalize(input: unknown): FormulaFieldConfig {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      throw this.invalid("config 必须是 JSON 对象");
    }
    const config = input as Record<string, unknown>;
    const unknownKeys = Object.keys(config).filter((key) => !CONFIG_KEYS.has(key));
    if (unknownKeys.length > 0) throw this.invalid("config 包含未知配置项", { unknownKeys });
    const expression = config.expression;
    const resultType = config.resultType;
    if (typeof expression !== "string" || expression.trim().length === 0 || expression.length > FORMULA_LIMITS.maxExpressionLength) {
      throw this.invalid("expression 必须是非空且不超过 4000 个字符的字符串");
    }
    if (typeof resultType !== "string" || !FORMULA_RESULT_TYPES.includes(resultType as FormulaResultType)) {
      throw this.invalid("resultType 不受支持", { resultTypes: FORMULA_RESULT_TYPES });
    }
    const normalized: FormulaFieldConfig = { expression, resultType: resultType as FormulaResultType };
    if (resultType === "number") {
      this.rejectKeys(config, ["expression", "resultType", "precision"]);
      normalized.precision = this.precision(config.precision, 10, 0);
    } else if (resultType === "currency") {
      this.rejectKeys(config, ["expression", "resultType", "currency", "precision"]);
      const currency = config.currency ?? "CNY";
      if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) throw this.invalid("currency 必须是三个大写英文字母");
      normalized.currency = currency;
      normalized.precision = this.precision(config.precision, 6, 2);
    } else if (resultType === "date") {
      this.rejectKeys(config, ["expression", "resultType", "includeTime", "format"]);
      const includeTime = config.includeTime ?? false;
      const format = config.format ?? "YYYY-MM-DD";
      if (typeof includeTime !== "boolean") throw this.invalid("includeTime 必须是布尔值");
      if (typeof format !== "string" || !DATE_FORMATS.includes(format as (typeof DATE_FORMATS)[number])) throw this.invalid("format 仅支持 YYYY-MM-DD 或 YYYY/MM/DD");
      normalized.includeTime = includeTime;
      normalized.format = format as FormulaFieldConfig["format"];
    } else {
      this.rejectKeys(config, ["expression", "resultType"]);
    }
    return normalized;
  }

  private precision(value: unknown, max: number, fallback: number): number {
    const result = value ?? fallback;
    if (typeof result !== "number" || !Number.isInteger(result) || result < 0 || result > max) throw this.invalid(`precision 必须是 0 到 ${max} 的整数`);
    return result;
  }

  private rejectKeys(config: Record<string, unknown>, allowed: string[]): void {
    const unknown = Object.keys(config).filter((key) => !allowed.includes(key));
    if (unknown.length > 0) throw this.invalid("当前 resultType 不允许这些配置项", { unknownKeys: unknown });
  }

  private invalid(reason: string, details: Record<string, unknown> = {}): ApiException {
    return new ApiException(HttpStatus.BAD_REQUEST, "INVALID_FORMULA_CONFIG", "公式字段配置不合法", { reason, ...details });
  }
}
