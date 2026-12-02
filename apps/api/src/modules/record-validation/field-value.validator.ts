import { HttpStatus, Injectable } from "@nestjs/common";

import {
  isBasicEditableFieldType,
  type BasicEditableFieldType,
  type JsonValue,
} from "@internal-multitable/shared";

import { ApiException } from "../../common/api.exception";

export interface ValueFieldOption {
  id: string;
  position: number;
  createdAt: Date;
  deletedAt: Date | null;
}

export interface ValueFieldDefinition {
  id: string;
  name: string;
  fieldType: string;
  required: boolean;
  readonly: boolean;
  config: unknown;
  options: ValueFieldOption[];
}

export interface FieldValueContext {
  allowExistingDeletedOptionIds?: ReadonlySet<string>;
  enforceReadonly?: boolean;
  enforceRequired?: boolean;
}

export type NormalizedFieldValue =
  | { blank: true }
  | { blank: false; value: Exclude<JsonValue, null> };

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

@Injectable()
export class FieldValueValidator {
  normalize(
    field: ValueFieldDefinition,
    input: unknown,
    context: FieldValueContext = {},
  ): NormalizedFieldValue {
    if (!isBasicEditableFieldType(field.fieldType)) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        "FIELD_TYPE_NOT_WRITABLE",
        "该字段类型当前不可通过 Record API 写入",
        { fieldId: field.id, fieldName: field.name, fieldType: field.fieldType },
      );
    }
    if (field.fieldType === "formula" || field.fieldType === "lookup" || field.fieldType === "rollup") {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        "FIELD_TYPE_NOT_WRITABLE",
        "计算字段由系统计算，不能通过 Record API 写入",
        { fieldId: field.id, fieldName: field.name, fieldType: field.fieldType },
      );
    }
    if (field.fieldType === "attachment") {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        "ATTACHMENT_FIELD_REQUIRES_UPLOAD",
        "附件字段必须通过附件上传接口写入",
        { fieldId: field.id, fieldName: field.name },
      );
    }
    if (context.enforceReadonly !== false && field.readonly) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        "READONLY_FIELD_WRITE",
        "只读字段不能通过 Record API 写入",
        { fieldId: field.id, fieldName: field.name },
      );
    }

    const result = this.normalizeByType(field, field.fieldType, input, context);
    if (
      result.blank &&
      context.enforceRequired !== false &&
      field.required
    ) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        "REQUIRED_FIELD_MISSING",
        "必填字段不能为空",
        { fieldId: field.id, fieldName: field.name },
      );
    }
    return result;
  }

  isBlank(fieldType: string, value: unknown): boolean {
    if (value === null || value === undefined) return true;
    if (
      (fieldType === "text" ||
        fieldType === "long_text" ||
        fieldType === "single_select" ||
        fieldType === "date") &&
      typeof value === "string" &&
      value.trim() === ""
    ) {
      return true;
    }
    return fieldType === "multi_select" && Array.isArray(value) && value.length === 0;
  }

  private normalizeByType(
    field: ValueFieldDefinition,
    fieldType: BasicEditableFieldType,
    input: unknown,
    context: FieldValueContext,
  ): NormalizedFieldValue {
    if (this.isBlank(fieldType, input)) return { blank: true };

    switch (fieldType) {
      case "text":
      case "long_text":
        if (typeof input !== "string") throw this.invalid(field, "值必须是字符串");
        return { blank: false, value: input };
      case "number":
      case "currency":
        return this.normalizeNumber(field, input);
      case "date":
        return this.normalizeDate(field, input);
      case "checkbox":
        if (typeof input !== "boolean") throw this.invalid(field, "值必须是布尔值");
        return { blank: false, value: input };
      case "single_select":
        return this.normalizeSingleSelect(field, input, context);
      case "multi_select":
        return this.normalizeMultiSelect(field, input, context);
      case "relation":
        return this.normalizeRelation(field, input);
      case "attachment":
        throw new ApiException(
          HttpStatus.BAD_REQUEST,
          "ATTACHMENT_FIELD_REQUIRES_UPLOAD",
          "附件字段必须通过附件上传接口写入",
          { fieldId: field.id, fieldName: field.name },
        );
      case "formula":
      case "lookup":
      case "rollup":
        throw new ApiException(
          HttpStatus.BAD_REQUEST,
          "FIELD_TYPE_NOT_WRITABLE",
          "计算字段由系统计算，不能通过 Record API 写入",
          { fieldId: field.id, fieldName: field.name, fieldType },
        );
    }
  }

  private normalizeRelation(field: ValueFieldDefinition, input: unknown): NormalizedFieldValue {
    if (input === null || input === undefined) return { blank: true };
    const config = this.requireConfig(field);
    const multiple = config.multiple === true;
    if (multiple) {
      if (!Array.isArray(input)) throw this.invalid(field, "多关联值必须是 Record UUID 数组");
      if (input.some((item) => typeof item !== "string" || !UUID_PATTERN.test(item))) {
        throw this.invalid(field, "多关联值必须是有效 Record UUID 数组");
      }
      const ids = input as string[];
      if (new Set(ids).size !== ids.length) throw this.invalid(field, "关联值不能包含重复 Record ID");
      return ids.length === 0 ? { blank: true } : { blank: false, value: ids };
    }
    if (typeof input !== "string" || !UUID_PATTERN.test(input)) {
      throw this.invalid(field, "单关联值必须是有效 Record UUID");
    }
    return { blank: false, value: input };
  }

  private normalizeNumber(
    field: ValueFieldDefinition,
    input: unknown,
  ): NormalizedFieldValue {
    if (
      typeof input !== "number" ||
      !Number.isFinite(input) ||
      Math.abs(input) > Number.MAX_SAFE_INTEGER
    ) {
      throw this.invalid(field, "值必须是安全范围内的有限 JSON number");
    }
    const config = this.requireConfig(field);
    const precision = config.precision;
    if (typeof precision !== "number" || !Number.isInteger(precision)) {
      throw this.invalid(field, "字段 precision 配置不合法");
    }
    if (this.decimalPlaces(input) > precision) {
      throw this.invalid(field, `小数位数不能超过 ${precision}`);
    }
    return { blank: false, value: input };
  }

  private normalizeDate(
    field: ValueFieldDefinition,
    input: unknown,
  ): NormalizedFieldValue {
    if (typeof input !== "string") throw this.invalid(field, "日期值必须是字符串");
    const config = this.requireConfig(field);
    if (config.includeTime === true) {
      if (
        !/^\d{4}-\d{2}-\d{2}T/.test(input) ||
        !/(?:Z|[+-]\d{2}:\d{2})$/.test(input)
      ) {
        throw this.invalid(field, "日期时间必须包含明确的时区或 UTC 标记");
      }
      const timestamp = new Date(input);
      if (!Number.isFinite(timestamp.getTime())) {
        throw this.invalid(field, "日期时间不合法");
      }
      return { blank: false, value: timestamp.toISOString() };
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input)) {
      throw this.invalid(field, "日期必须使用 YYYY-MM-DD 存储格式");
    }
    const timestamp = new Date(`${input}T00:00:00.000Z`);
    if (!Number.isFinite(timestamp.getTime()) || timestamp.toISOString().slice(0, 10) !== input) {
      throw this.invalid(field, "日期不合法");
    }
    return { blank: false, value: input };
  }

  private normalizeSingleSelect(
    field: ValueFieldDefinition,
    input: unknown,
    context: FieldValueContext,
  ): NormalizedFieldValue {
    if (typeof input !== "string" || !UUID_PATTERN.test(input)) {
      throw this.optionNotFound(field);
    }
    const option = field.options.find((candidate) => candidate.id === input);
    if (
      !option ||
      (option.deletedAt !== null &&
        !context.allowExistingDeletedOptionIds?.has(option.id))
    ) {
      throw this.optionNotFound(field);
    }
    return { blank: false, value: option.id };
  }

  private normalizeMultiSelect(
    field: ValueFieldDefinition,
    input: unknown,
    context: FieldValueContext,
  ): NormalizedFieldValue {
    if (!Array.isArray(input)) throw this.invalid(field, "多选值必须是 Option UUID 数组");
    if (input.some((item) => typeof item !== "string" || !UUID_PATTERN.test(item))) {
      throw this.optionNotFound(field);
    }
    const optionIds = input as string[];
    if (new Set(optionIds).size !== optionIds.length) {
      throw this.invalid(field, "多选值不能包含重复 Option ID");
    }
    const byId = new Map(field.options.map((option) => [option.id, option]));
    const options = optionIds.map((id) => byId.get(id));
    if (
      options.some(
        (option) =>
          !option ||
          (option.deletedAt !== null &&
            !context.allowExistingDeletedOptionIds?.has(option.id)),
      )
    ) {
      throw this.optionNotFound(field);
    }
    const sorted = [...(options as ValueFieldOption[])].sort(
      (left, right) =>
        left.position - right.position ||
        left.createdAt.getTime() - right.createdAt.getTime() ||
        left.id.localeCompare(right.id),
    );
    return { blank: false, value: sorted.map((option) => option.id) };
  }

  private decimalPlaces(value: number): number {
    const [coefficient, exponentText] = value.toString().toLowerCase().split("e");
    const decimalLength = coefficient?.split(".")[1]?.length ?? 0;
    const exponent = exponentText === undefined ? 0 : Number(exponentText);
    return Math.max(0, decimalLength - exponent);
  }

  private requireConfig(field: ValueFieldDefinition): Record<string, unknown> {
    if (typeof field.config !== "object" || field.config === null || Array.isArray(field.config)) {
      throw this.invalid(field, "字段配置不合法");
    }
    return field.config as Record<string, unknown>;
  }

  private invalid(field: ValueFieldDefinition, reason: string): ApiException {
    return new ApiException(
      HttpStatus.BAD_REQUEST,
      "FIELD_VALIDATION_ERROR",
      "字段值不合法",
      { fieldId: field.id, fieldName: field.name, reason },
    );
  }

  private optionNotFound(field: ValueFieldDefinition): ApiException {
    return new ApiException(
      HttpStatus.BAD_REQUEST,
      "FIELD_OPTION_NOT_FOUND",
      "字段选项不存在、已删除或不属于该字段",
      { fieldId: field.id, fieldName: field.name },
    );
  }
}
