import type {
  FieldDefinition,
  GridViewDto,
  ViewConfig,
  ViewFilter,
  ViewGroup,
  ViewSort,
} from "@internal-multitable/shared";
import { DEFAULT_VIEW_CONFIG } from "@internal-multitable/shared";

export interface EffectiveViewDefinition {
  config: ViewConfig;
  filters: ViewFilter[];
  sorts: ViewSort[];
  groups: ViewGroup[];
}

export function defaultViewConfig(): ViewConfig {
  return {
    filterConjunction: DEFAULT_VIEW_CONFIG.filterConjunction,
    hiddenFieldIds: [...DEFAULT_VIEW_CONFIG.hiddenFieldIds],
    fieldOrder: [...DEFAULT_VIEW_CONFIG.fieldOrder],
    columnWidths: { ...DEFAULT_VIEW_CONFIG.columnWidths },
    frozenFieldIds: [...DEFAULT_VIEW_CONFIG.frozenFieldIds],
    searchMode: DEFAULT_VIEW_CONFIG.searchMode,
    fillRules: [...DEFAULT_VIEW_CONFIG.fillRules],
    groupAggregations: { ...DEFAULT_VIEW_CONFIG.groupAggregations },
    aggregateSort: DEFAULT_VIEW_CONFIG.aggregateSort,
    expandedGroupKeys: [...(DEFAULT_VIEW_CONFIG.expandedGroupKeys ?? [])],
    showGroupRecordCount: DEFAULT_VIEW_CONFIG.showGroupRecordCount,
  };
}

function optionalStringArray(value: unknown, path: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`Invalid View definition: ${path} must be an array of strings`);
  }
  return [...value];
}

function optionalDefinitionArray<T>(value: unknown, path: string): T[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new Error(`Invalid View definition: ${path} must be an array`);
  }
  return value as T[];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizedColumnWidths(value: unknown): Record<string, number> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid View definition: config.columnWidths must be an object");
  }
  const entries = Object.entries(value).filter(
    (entry): entry is [string, number] =>
      typeof entry[1] === "number" && Number.isFinite(entry[1]),
  );
  if (entries.length !== Object.keys(value).length) {
    throw new Error("Invalid View definition: config.columnWidths values must be numbers");
  }
  return Object.fromEntries(entries);
}

export function cloneDefinition(view: Pick<GridViewDto, "config" | "filters" | "sorts" | "groups">): EffectiveViewDefinition {
  const config = view.config as Partial<ViewConfig> | null | undefined;
  if (config !== undefined && config !== null && !isObject(config)) {
    throw new Error("Invalid View definition: config must be an object");
  }
  const filterConjunction = config?.filterConjunction ?? DEFAULT_VIEW_CONFIG.filterConjunction;
  if (filterConjunction !== "all" && filterConjunction !== "any") {
    throw new Error("Invalid View definition: config.filterConjunction must be all or any");
  }
  const filters = optionalDefinitionArray<ViewFilter>(view.filters, "filters");
  const sorts = optionalDefinitionArray<ViewSort>(view.sorts, "sorts");
  const groups = optionalDefinitionArray<ViewGroup>(view.groups, "groups");
  if (filters.some((filter) => !isObject(filter) || typeof filter.fieldId !== "string" || typeof filter.operator !== "string")) {
    throw new Error("Invalid View definition: filters contain an invalid condition");
  }
  if (sorts.some((sort) => !isObject(sort) || typeof sort.fieldId !== "string" || !["asc", "desc"].includes(String(sort.direction)))) {
    throw new Error("Invalid View definition: sorts contain an invalid condition");
  }
  if (groups.some((group) => !isObject(group) || typeof group.fieldId !== "string" || !["asc", "desc"].includes(String(group.direction)))) {
    throw new Error("Invalid View definition: groups contain an invalid condition");
  }
  const normalizedConfig: ViewConfig = {
    filterConjunction,
    hiddenFieldIds: optionalStringArray(config?.hiddenFieldIds, "config.hiddenFieldIds"),
    fieldOrder: optionalStringArray(config?.fieldOrder, "config.fieldOrder"),
    columnWidths: normalizedColumnWidths(config?.columnWidths),
    frozenFieldIds: optionalStringArray(config?.frozenFieldIds, "config.frozenFieldIds"),
    searchMode: config?.searchMode ?? DEFAULT_VIEW_CONFIG.searchMode,
    fillRules: Array.isArray(config?.fillRules) ? config.fillRules.map((rule) => ({ ...rule })) : [],
    groupAggregations: isObject(config?.groupAggregations) ? { ...config.groupAggregations } as ViewConfig["groupAggregations"] : {},
    ...(isObject(config?.aggregateSort) ? { aggregateSort: config.aggregateSort as ViewConfig["aggregateSort"] } : {}),
    expandedGroupKeys: optionalStringArray(config?.expandedGroupKeys, "config.expandedGroupKeys"),
    showGroupRecordCount: config?.showGroupRecordCount !== false,
  };
  return {
    config: normalizedConfig,
    filters: filters.map(({ fieldId, operator, value }) => ({ fieldId, operator, ...(value === undefined ? {} : { value }) })),
    sorts: sorts.map(({ fieldId, direction }) => ({ fieldId, direction })),
    groups: groups.map(({ fieldId, direction }) => ({ fieldId, direction })),
  };
}

export function definitionEquals(left: EffectiveViewDefinition | null, right: EffectiveViewDefinition | null): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function effectiveFieldOrder(fields: FieldDefinition[], config: ViewConfig): FieldDefinition[] {
  return effectiveAllFieldOrder(fields, config).filter(
    (field) => !config.hiddenFieldIds.includes(field.id),
  );
}

export function effectiveAllFieldOrder(fields: FieldDefinition[], config: ViewConfig): FieldDefinition[] {
  const byId = new Map(fields.map((field) => [field.id, field]));
  const explicit = config.fieldOrder.flatMap((fieldId) => {
    const field = byId.get(fieldId);
    return field ? [field] : [];
  });
  const seen = new Set(explicit.map((field) => field.id));
  return [
    ...explicit,
    ...[...fields]
      .sort((left, right) => left.position - right.position || left.id.localeCompare(right.id))
      .filter((field) => !seen.has(field.id)),
  ];
}
