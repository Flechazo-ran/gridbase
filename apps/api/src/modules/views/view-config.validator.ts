import { HttpStatus, Injectable } from "@nestjs/common";

import {
  AGGREGATE_SORT_KEYS,
  FILL_COLORS,
  SEARCH_MODES,
  SORT_DIRECTIONS,
  VIEW_FILTER_OPERATORS,
  type ConditionalFillRule,
  type FieldType,
  type GroupAggregation,
  type ViewConfig,
} from "@internal-multitable/shared";

import { ApiException } from "../../common/api.exception";

interface ConfigField {
  id: string;
  position: number;
  fieldType?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function uniqueStrings(value: unknown, key: string): string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    throw invalidConfig(`${key} 必须是字段 ID 数组`);
  }
  if (new Set(value).size !== value.length) {
    throw invalidConfig(`${key} 不能包含重复字段 ID`);
  }
  return [...value];
}

function invalidConfig(message: string, details: Record<string, unknown> = {}): ApiException {
  return new ApiException(HttpStatus.BAD_REQUEST, "INVALID_VIEW_CONFIG", message, details);
}

export const normalizedDefaultViewConfig = (): ViewConfig => ({
  filterConjunction: "all",
  hiddenFieldIds: [],
  fieldOrder: [],
  columnWidths: {},
  frozenFieldIds: [],
  searchMode: "results_only",
  fillRules: [],
  groupAggregations: {},
  expandedGroupKeys: [],
  showGroupRecordCount: true,
});

function normalizeFillRules(value: unknown, fields: ConfigField[]): ConditionalFillRule[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 20) throw invalidConfig("fillRules 必须是不超过 20 项的数组");
  const byId = new Map(fields.map((field) => [field.id, field]));
  const ids = new Set<string>();
  return value.map((entry, index) => {
    if (!isRecord(entry)) throw invalidConfig("填色条件必须是对象", { index });
    const { id, fieldId, operator, color } = entry;
    if (typeof id !== "string" || !id.trim() || ids.has(id)) throw invalidConfig("填色条件 ID 必须唯一", { index });
    ids.add(id);
    if (typeof fieldId !== "string" || !byId.has(fieldId)) throw invalidConfig("填色条件包含不存在、已删除或其他表字段", { index, fieldId });
    const fieldType = byId.get(fieldId)?.fieldType as FieldType | undefined;
    const operators = fieldType ? VIEW_FILTER_OPERATORS[fieldType as keyof typeof VIEW_FILTER_OPERATORS] as readonly string[] | undefined : undefined;
    if (typeof operator !== "string" || (operators && !operators.includes(operator))) throw invalidConfig("填色条件操作符不适用于所选字段", { index, operator });
    if (typeof color !== "string" || !FILL_COLORS.includes(color as never)) throw invalidConfig("填色颜色不受支持", { index, color });
    return {
      id,
      fieldId,
      operator: operator as ConditionalFillRule["operator"],
      ...(entry.value === undefined ? {} : { value: entry.value as ConditionalFillRule["value"] }),
      color: color as ConditionalFillRule["color"],
    };
  });
}

function normalizeGroupAggregations(value: unknown, fields: ConfigField[]): Record<string, GroupAggregation> {
  if (value === undefined) return {};
  if (!isRecord(value)) throw invalidConfig("groupAggregations 必须是对象");
  const byId = new Map(fields.map((field) => [field.id, field]));
  const result: Record<string, GroupAggregation> = {};
  for (const [fieldId, aggregation] of Object.entries(value)) {
    const field = byId.get(fieldId);
    if (!field) throw invalidConfig("groupAggregations 包含不存在、已删除或其他表字段", { fieldId });
    if (field.fieldType !== "number" && field.fieldType !== "currency") throw invalidConfig("只有数值字段可以配置分组统计", { fieldId });
    if (aggregation !== "none" && aggregation !== "sum") throw invalidConfig("分组统计只允许不展示或求和", { fieldId, aggregation });
    result[fieldId] = aggregation;
  }
  return result;
}

function normalizeAggregateSort(value: unknown): ViewConfig["aggregateSort"] {
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value) || !AGGREGATE_SORT_KEYS.includes(value.key as never) || !SORT_DIRECTIONS.includes(value.direction as never)) {
    throw invalidConfig("aggregateSort 配置不合法");
  }
  return {
    key: value.key as NonNullable<ViewConfig["aggregateSort"]>["key"],
    direction: value.direction as NonNullable<ViewConfig["aggregateSort"]>["direction"],
  };
}

@Injectable()
export class ViewConfigValidator {
  normalize(input: unknown, fields: ConfigField[]): ViewConfig {
    if (input === undefined) return normalizedDefaultViewConfig();
    if (!isRecord(input)) throw invalidConfig("View 配置必须是对象");
    const allowed = new Set([
      "filterConjunction",
      "hiddenFieldIds",
      "fieldOrder",
      "columnWidths",
      "frozenFieldIds",
      "density",
      "searchMode",
      "fillRules",
      "groupAggregations",
      "aggregateSort",
      "expandedGroupKeys",
      "showGroupRecordCount",
    ]);
    const unknownKey = Object.keys(input).find((key) => !allowed.has(key));
    if (unknownKey) throw invalidConfig("View 配置包含未知字段", { key: unknownKey });

    const fieldIds = new Set(fields.map((field) => field.id));
    const conjunction = input.filterConjunction ?? "all";
    if (conjunction !== "all" && conjunction !== "any") {
      throw invalidConfig("filterConjunction 必须为 all 或 any");
    }
    const hiddenFieldIds = input.hiddenFieldIds === undefined
      ? []
      : uniqueStrings(input.hiddenFieldIds, "hiddenFieldIds");
    const fieldOrder = input.fieldOrder === undefined
      ? []
      : uniqueStrings(input.fieldOrder, "fieldOrder");
    const frozenFieldIds = input.frozenFieldIds === undefined
      ? []
      : uniqueStrings(input.frozenFieldIds, "frozenFieldIds");
    const searchMode = input.searchMode ?? "results_only";
    if (typeof searchMode !== "string" || !SEARCH_MODES.includes(searchMode as never)) throw invalidConfig("searchMode 不受支持");
    const fillRules = normalizeFillRules(input.fillRules, fields);
    const groupAggregations = normalizeGroupAggregations(input.groupAggregations, fields);
    const aggregateSort = normalizeAggregateSort(input.aggregateSort);
    const expandedGroupKeys = input.expandedGroupKeys === undefined
      ? []
      : uniqueStrings(input.expandedGroupKeys, "expandedGroupKeys");
    const showGroupRecordCount = input.showGroupRecordCount ?? true;
    if (typeof showGroupRecordCount !== "boolean") throw invalidConfig("showGroupRecordCount 必须为布尔值");
    for (const [key, ids] of Object.entries({ hiddenFieldIds, fieldOrder, frozenFieldIds })) {
      const unknown = ids.find((id) => !fieldIds.has(id));
      if (unknown) throw invalidConfig(`${key} 包含不存在、已删除或其他表字段`, { fieldId: unknown });
    }

    const rawWidths = input.columnWidths ?? {};
    if (!isRecord(rawWidths)) throw invalidConfig("columnWidths 必须是对象");
    const columnWidths: Record<string, number> = {};
    for (const [fieldId, width] of Object.entries(rawWidths)) {
      if (!fieldIds.has(fieldId)) {
        throw invalidConfig("columnWidths 包含不存在、已删除或其他表字段", { fieldId });
      }
      if (typeof width !== "number" || !Number.isInteger(width) || width < 80 || width > 600) {
        throw invalidConfig("列宽必须是 80 到 600 之间的整数", { fieldId, width });
      }
      columnWidths[fieldId] = width;
    }

    const hidden = new Set(hiddenFieldIds);
    const explicit = fieldOrder.filter((fieldId) => !hidden.has(fieldId));
    const orderedRemaining = [...fields]
      .sort((left, right) => left.position - right.position || left.id.localeCompare(right.id))
      .map((field) => field.id)
      .filter((fieldId) => !hidden.has(fieldId) && !explicit.includes(fieldId));
    const visibleOrder = [...explicit, ...orderedRemaining];
    if (!frozenFieldIds.every((fieldId, index) => visibleOrder[index] === fieldId)) {
      throw invalidConfig("冻结字段必须是可见字段顺序的连续前缀");
    }
    return {
      filterConjunction: conjunction,
      hiddenFieldIds,
      fieldOrder,
      columnWidths,
      frozenFieldIds,
      searchMode: searchMode as ViewConfig["searchMode"],
      fillRules,
      groupAggregations,
      ...(aggregateSort ? { aggregateSort } : {}),
      expandedGroupKeys,
      showGroupRecordCount,
    };
  }
}

/** Remove only layout references; semantic filter/sort/group references are guarded separately. */
export function pruneViewLayoutConfig(input: unknown, fieldId: string): ViewConfig {
  const raw = isRecord(input) ? input : {};
  const arrays = (key: string): string[] =>
    Array.isArray(raw[key]) ? raw[key].filter((entry): entry is string => typeof entry === "string" && entry !== fieldId) : [];
  const rawWidths = isRecord(raw.columnWidths) ? raw.columnWidths : {};
  const columnWidths: Record<string, number> = {};
  for (const [key, value] of Object.entries(rawWidths)) {
    if (key !== fieldId && typeof value === "number" && Number.isInteger(value) && value >= 80 && value <= 600) {
      columnWidths[key] = value;
    }
  }
  return {
    filterConjunction: raw.filterConjunction === "any" ? "any" : "all",
    hiddenFieldIds: arrays("hiddenFieldIds"),
    fieldOrder: arrays("fieldOrder"),
    columnWidths,
    frozenFieldIds: arrays("frozenFieldIds"),
    searchMode: SEARCH_MODES.includes(raw.searchMode as never) ? raw.searchMode as ViewConfig["searchMode"] : "results_only",
    fillRules: Array.isArray(raw.fillRules)
      ? raw.fillRules.filter((entry): entry is ConditionalFillRule => isRecord(entry) && entry.fieldId !== fieldId) as ConditionalFillRule[]
      : [],
    groupAggregations: Object.fromEntries(Object.entries(isRecord(raw.groupAggregations) ? raw.groupAggregations : {}).filter(([key, value]) => key !== fieldId && (value === "none" || value === "sum"))) as Record<string, GroupAggregation>,
    expandedGroupKeys: arrays("expandedGroupKeys"),
    showGroupRecordCount: raw.showGroupRecordCount !== false,
  };
}
