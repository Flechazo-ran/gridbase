import {
  isBasicEditableFieldType,
  type FieldDefinition,
  type JsonValue,
  type RelationOptionDto,
} from "@internal-multitable/shared";

export class ClipboardValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClipboardValueError";
  }
}

function configNumber(field: FieldDefinition, key: string, fallback: number): number {
  const value = field.config[key];
  return typeof value === "number" ? value : fallback;
}

function parseNumber(field: FieldDefinition, input: string): number {
  const plain = /^-?(?:\d+|\d*\.\d+)$/;
  const grouped = /^-?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/;
  if (!plain.test(input) && !grouped.test(input)) {
    throw new ClipboardValueError("不是有效的纯数字");
  }
  const value = Number(input.replaceAll(",", ""));
  if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) {
    throw new ClipboardValueError("数字超出安全范围");
  }
  const precision = configNumber(field, "precision", 0);
  const decimals = input.replaceAll(",", "").split(".")[1]?.length ?? 0;
  if (decimals > precision) {
    throw new ClipboardValueError(`小数位数不能超过 ${precision}`);
  }
  return value;
}

function validDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function parseClipboardCellForField(
  field: FieldDefinition,
  rawInput: string,
): JsonValue {
  if (field.fieldType === "formula") throw new ClipboardValueError("公式字段为只读字段");
  if (field.fieldType === "lookup" || field.fieldType === "rollup") {
    throw new ClipboardValueError("计算字段为只读字段");
  }
  if (field.fieldType === "attachment") {
    throw new ClipboardValueError("附件字段不能通过粘贴写入，请在记录详情中上传文件");
  }
  if (field.readonly) throw new ClipboardValueError("只读字段不能粘贴");
  if (!isBasicEditableFieldType(field.fieldType)) {
    throw new ClipboardValueError("该字段类型暂不支持写入");
  }
  const trimmed = rawInput.trim();
  if (trimmed === "") return null;

  switch (field.fieldType) {
    case "text":
    case "long_text":
      return rawInput;
    case "number":
    case "currency":
      return parseNumber(field, trimmed);
    case "date": {
      if (field.config.includeTime === true) {
        if (!/^\d{4}-\d{2}-\d{2}T/.test(trimmed) || !/(?:Z|[+-]\d{2}:\d{2})$/.test(trimmed)) {
          throw new ClipboardValueError("日期时间必须是包含时区的 ISO 格式");
        }
        const date = new Date(trimmed);
        if (!Number.isFinite(date.getTime())) throw new ClipboardValueError("日期时间不合法");
        return date.toISOString();
      }
      const normalized = /^\d{4}\/\d{2}\/\d{2}$/.test(trimmed)
        ? trimmed.replaceAll("/", "-")
        : trimmed;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized) || !validDate(normalized)) {
        throw new ClipboardValueError("日期必须使用 YYYY-MM-DD 或字段配置格式");
      }
      return normalized;
    }
    case "checkbox": {
      const truthy = new Set(["true", "1", "是", "✓", "☑"]);
      const falsy = new Set(["false", "0", "否"]);
      const normalized = trimmed.toLocaleLowerCase();
      if (truthy.has(normalized)) return true;
      if (falsy.has(normalized)) return false;
      throw new ClipboardValueError("复选框值必须是 TRUE/FALSE、1/0 或 是/否");
    }
    case "single_select": {
      const option = field.options.find(
        (candidate) =>
          !candidate.isDeleted &&
          candidate.label.toLocaleLowerCase() === trimmed.toLocaleLowerCase(),
      );
      if (!option) throw new ClipboardValueError("找不到对应的有效选项");
      return option.id;
    }
    case "multi_select": {
      const labels = trimmed.split(/[;；]/).map((label) => label.trim());
      if (labels.some((label) => label === "")) {
        throw new ClipboardValueError("多选值包含空选项");
      }
      const normalized = labels.map((label) => label.toLocaleLowerCase());
      if (new Set(normalized).size !== normalized.length) {
        throw new ClipboardValueError("多选值不能包含重复选项");
      }
      return labels.map((label) => {
        const option = field.options.find(
          (candidate) =>
            !candidate.isDeleted &&
            candidate.label.toLocaleLowerCase() === label.toLocaleLowerCase(),
        );
        if (!option) throw new ClipboardValueError(`找不到有效选项“${label}”`);
        return option.id;
      });
    }
    case "relation":
      throw new ClipboardValueError("关联字段需要先解析目标记录标签");
  }
}

export async function parseRelationClipboardCellForField(
  field: FieldDefinition,
  rawInput: string,
  searchOptions: (search: string) => Promise<RelationOptionDto[]>,
): Promise<JsonValue> {
  if (field.fieldType !== "relation") {
    return parseClipboardCellForField(field, rawInput);
  }
  if (field.readonly) throw new ClipboardValueError("只读字段不能粘贴");
  const trimmed = rawInput.trim();
  const multiple = field.config.multiple === true;
  if (trimmed === "") return multiple ? [] : null;
  const labels = multiple
    ? trimmed.split(/[;；]/).map((label) => label.trim())
    : [trimmed];
  if (labels.some((label) => label === "")) {
    throw new ClipboardValueError("关联值包含空标签");
  }
  const normalized = labels.map((label) => label.toLocaleLowerCase());
  if (new Set(normalized).size !== normalized.length) {
    throw new ClipboardValueError("关联值不能包含重复标签");
  }
  const targetIds = await Promise.all(
    labels.map(async (label) => {
      const matches = (await searchOptions(label)).filter(
        (option) => option.label.toLocaleLowerCase() === label.toLocaleLowerCase(),
      );
      if (matches.length === 0) {
        throw new ClipboardValueError(`找不到关联记录“${label}”`);
      }
      if (matches.length > 1) {
        throw new ClipboardValueError(`关联记录标签“${label}”不唯一，请使用选择器`);
      }
      return matches[0]!.recordId;
    }),
  );
  return multiple ? targetIds : targetIds[0]!;
}
