import { HttpStatus, Injectable } from "@nestjs/common";

import type { JsonValue } from "@internal-multitable/shared";

import { ApiException } from "../../common/api.exception";
import type { RecordField } from "../records/records.repository";
import type {
  ImportResolutionContext,
  ParsedImportCell,
} from "./import-export.types";

function normalizedLabel(value: string): string {
  return value.trim().toLowerCase();
}

@Injectable()
export class ImportValueParser {
  parse(
    field: RecordField,
    cell: ParsedImportCell,
    context: ImportResolutionContext,
  ): JsonValue | undefined {
    if (cell.formula) {
      throw this.invalid("IMPORT_FORMULA_CELL_NOT_SUPPORTED", "不支持导入 Excel 公式单元格");
    }
    if (cell.merged) {
      throw this.invalid("IMPORT_MERGED_CELL_NOT_SUPPORTED", "不支持导入合并单元格");
    }
    if (cell.error) {
      throw this.invalid("IMPORT_CELL_ERROR", "Excel 错误单元格不能导入");
    }
    if (this.isBlank(cell.value)) return undefined;

    switch (field.fieldType) {
      case "text":
      case "long_text":
        return this.text(cell.value);
      case "number":
      case "currency":
        return this.number(cell.value);
      case "date":
        return this.date(field, cell.value);
      case "checkbox":
        return this.checkbox(cell.value);
      case "single_select":
        return this.singleSelect(field, cell.value, context);
      case "multi_select":
        return this.multiSelect(field, cell.value, context);
      case "relation":
        return this.relation(field, cell.value, context);
      default:
        throw this.invalid("IMPORT_FIELD_NOT_WRITABLE", "该字段不能作为导入目标");
    }
  }

  private text(value: ParsedImportCell["value"]): string {
    if (value instanceof Date) return value.toISOString();
    return String(value);
  }

  private number(value: ParsedImportCell["value"]): number {
    if (typeof value === "number") {
      if (Number.isFinite(value)) return value;
      throw this.invalid("FIELD_VALIDATION_ERROR", "数值必须是有限数字");
    }
    if (typeof value !== "string") {
      throw this.invalid("FIELD_VALIDATION_ERROR", "数值格式不合法");
    }
    const trimmed = value.trim();
    if (!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(trimmed)) {
      throw this.invalid("FIELD_VALIDATION_ERROR", "数值格式不合法");
    }
    const parsed = Number(trimmed.replaceAll(",", ""));
    if (!Number.isFinite(parsed)) {
      throw this.invalid("FIELD_VALIDATION_ERROR", "数值格式不合法");
    }
    return parsed;
  }

  private date(field: RecordField, value: ParsedImportCell["value"]): string {
    const config = this.config(field);
    if (value instanceof Date) {
      if (config.includeTime === true) return value.toISOString();
      const year = value.getUTCFullYear();
      const month = String(value.getUTCMonth() + 1).padStart(2, "0");
      const day = String(value.getUTCDate()).padStart(2, "0");
      return `${year}-${month}-${day}`;
    }
    if (typeof value !== "string") {
      throw this.invalid("FIELD_VALIDATION_ERROR", "日期格式不合法");
    }
    const trimmed = value.trim();
    if (config.includeTime === true) {
      if (!/^\d{4}-\d{2}-\d{2}T/.test(trimmed) || !/(?:Z|[+-]\d{2}:\d{2})$/.test(trimmed)) {
        throw this.invalid("FIELD_VALIDATION_ERROR", "日期时间必须是包含时区的 ISO 格式");
      }
      const timestamp = new Date(trimmed);
      if (Number.isNaN(timestamp.getTime())) {
        throw this.invalid("FIELD_VALIDATION_ERROR", "日期时间不合法");
      }
      return timestamp.toISOString();
    }
    const normalized = config.format === "YYYY/MM/DD" && /^\d{4}\/\d{2}\/\d{2}$/.test(trimmed)
      ? trimmed.replaceAll("/", "-")
      : trimmed;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
      throw this.invalid("FIELD_VALIDATION_ERROR", "日期格式不合法");
    }
    const timestamp = new Date(`${normalized}T00:00:00.000Z`);
    if (Number.isNaN(timestamp.getTime()) || timestamp.toISOString().slice(0, 10) !== normalized) {
      throw this.invalid("FIELD_VALIDATION_ERROR", "日期不合法");
    }
    return normalized;
  }

  private checkbox(value: ParsedImportCell["value"]): boolean {
    if (typeof value === "boolean") return value;
    if (typeof value === "number" && (value === 0 || value === 1)) return value === 1;
    if (typeof value === "string") {
      const normalized = value.trim().toLowerCase();
      if (["true", "1", "是", "✓", "☑"].includes(normalized)) return true;
      if (["false", "0", "否"].includes(normalized)) return false;
    }
    throw this.invalid("FIELD_VALIDATION_ERROR", "复选框只接受 TRUE/FALSE、1/0、是/否、✓ 或 ☑");
  }

  private singleSelect(
    field: RecordField,
    value: ParsedImportCell["value"],
    context: ImportResolutionContext,
  ): string {
    const label = this.scalarLabel(value);
    const optionId = context.optionsByField.get(field.id)?.get(normalizedLabel(label));
    if (!optionId) throw this.invalid("FIELD_OPTION_NOT_FOUND", "字段选项不存在或已删除");
    return optionId;
  }

  private multiSelect(
    field: RecordField,
    value: ParsedImportCell["value"],
    context: ImportResolutionContext,
  ): string[] {
    const labels = this.labels(value);
    const normalized = labels.map(normalizedLabel);
    if (new Set(normalized).size !== normalized.length) {
      throw this.invalid("FIELD_VALIDATION_ERROR", "多选值不能包含重复选项");
    }
    const options = context.optionsByField.get(field.id);
    const ids = normalized.map((label) => options?.get(label));
    if (ids.some((id) => !id)) {
      throw this.invalid("FIELD_OPTION_NOT_FOUND", "字段选项不存在或已删除");
    }
    return ids as string[];
  }

  private relation(
    field: RecordField,
    value: ParsedImportCell["value"],
    context: ImportResolutionContext,
  ): string | string[] {
    const config = this.config(field);
    const labels = config.multiple === true ? this.labels(value) : [this.scalarLabel(value)];
    const normalized = labels.map(normalizedLabel);
    if (new Set(normalized).size !== normalized.length) {
      throw this.invalid("FIELD_VALIDATION_ERROR", "关联值不能包含重复目标");
    }
    const index = context.relationsByField.get(field.id);
    const targetIds = normalized.map((label) => {
      const candidates = index?.byNormalizedLabel.get(label) ?? [];
      if (candidates.length === 0) {
        throw this.invalid("RELATION_TARGET_NOT_FOUND", "未找到关联目标记录");
      }
      if (candidates.length > 1) {
        throw this.invalid("RELATION_TARGET_AMBIGUOUS", "关联记录匹配不唯一");
      }
      return candidates[0]!;
    });
    return config.multiple === true ? targetIds : targetIds[0]!;
  }

  private scalarLabel(value: ParsedImportCell["value"]): string {
    if (value instanceof Date) return value.toISOString();
    return String(value).trim();
  }

  private labels(value: ParsedImportCell["value"]): string[] {
    return this.scalarLabel(value)
      .split(/[;；]/)
      .map((label) => label.trim())
      .filter(Boolean);
  }

  private config(field: RecordField): Record<string, unknown> {
    if (typeof field.config !== "object" || field.config === null || Array.isArray(field.config)) {
      throw this.invalid("FIELD_VALIDATION_ERROR", "字段配置不合法");
    }
    return field.config as Record<string, unknown>;
  }

  private isBlank(value: ParsedImportCell["value"]): boolean {
    return value === null || value === undefined || (typeof value === "string" && value.trim() === "");
  }

  private invalid(code: string, message: string): ApiException {
    return new ApiException(HttpStatus.BAD_REQUEST, code, message);
  }
}
