import { HttpStatus, Injectable } from "@nestjs/common";

import {
  GROUPABLE_FIELD_TYPES,
  MAX_VIEW_GROUPS,
  SORTABLE_FIELD_TYPES,
  VIEW_FILTER_OPERATORS,
  type FilterConjunction,
  type JsonValue,
  type RecordListResponse,
  type SortDirection,
} from "@internal-multitable/shared";

import { ApiException } from "../../common/api.exception";
import { Prisma, type Prisma as PrismaTypes } from "../../generated/prisma/client";
import type { AuthUserDto } from "../auth/auth.types";
import { PermissionService } from "../permissions/permissions.service";
import { RecordsRepository, type RecordField, type StoredRecord } from "../records/records.repository";
import { RecordsService } from "../records/records.service";
import { RelationsService } from "../relations/relations.service";
import { QueryRecordsDto } from "./dto/view.dto";
import { ViewsRepository } from "./views.repository";
import { StandardManagementService } from "../business/standard-management/standard-management.service";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const VALUELESS_OPERATORS = new Set(["is_empty", "is_not_empty", "is_true", "is_false"]);

interface ValidatedFilter {
  field: RecordField;
  operator: string;
  value?: JsonValue;
}

interface ValidatedSort {
  field: RecordField;
  direction: SortDirection;
}

export interface ValidatedQueryDefinition {
  filterConjunction: FilterConjunction;
  filters: ValidatedFilter[];
  sorts: ValidatedSort[];
  groups: ValidatedSort[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function bad(code: string, message: string, details: Record<string, unknown> = {}): ApiException {
  return new ApiException(HttpStatus.BAD_REQUEST, code, message, details);
}

function direction(value: unknown, code: "INVALID_SORT" | "INVALID_GROUP"): SortDirection {
  if (value !== "asc" && value !== "desc") throw bad(code, "排序方向必须是 asc 或 desc");
  return value;
}

function validDate(value: unknown, includeTime: boolean): value is string {
  if (typeof value !== "string") return false;
  if (!includeTime) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && !Number.isNaN(Date.parse(value));
}

@Injectable()
export class RecordQueryService {
  constructor(
    private readonly viewsRepository: ViewsRepository,
    private readonly recordsRepository: RecordsRepository,
    private readonly recordsService: RecordsService,
    private readonly permissions: PermissionService,
    private readonly relations: RelationsService,
    private readonly standardManagement: StandardManagementService,
  ) {}

  async execute(
    tableId: string,
    input: QueryRecordsDto,
    user: AuthUserDto,
  ): Promise<RecordListResponse> {
    const derived = await this.standardManagement.queryDerived(tableId, input, user);
    if (derived) return derived;
    const page = await this.queryPage(tableId, input, user);
    return {
      items: (await this.recordsService.toResponses(page.items, page.fields, user)) as unknown as RecordListResponse["items"],
      total: page.total,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async queryPage(
    tableId: string,
    input: QueryRecordsDto,
    user: AuthUserDto,
  ): Promise<{ items: StoredRecord[]; total: number; fields: RecordField[] }> {
    const table = await this.viewsRepository.findActiveTable(tableId);
    if (!table) throw new ApiException(HttpStatus.NOT_FOUND, "TABLE_NOT_FOUND", "数据表不存在或已删除");
    if (!user.isAdmin) await this.permissions.requireView(user.id, tableId);
    const fields = await this.recordsRepository.listActiveFields(tableId);
    const definition = await this.validateDefinition(tableId, input, fields, user);
    const relationTargetTableIds = this.relationTargetIds(fields);
    const searchableRelationTargetTableIds = user.isAdmin
      ? relationTargetTableIds
      : (await Promise.all(relationTargetTableIds.map(async (targetTableId) =>
        (await this.permissions.canViewTable(user.id, targetTableId)) ? targetTableId : null,
      ))).filter((value): value is string => value !== null);
    const search = input.search?.trim() || undefined;
    const searchPredicate = search
      ? this.recordsRepository.searchPredicate(search, searchableRelationTargetTableIds)
      : Prisma.sql`TRUE`;
    const filterPredicate = this.compileFilters(definition.filters, definition.filterConjunction);
    const orderBy = this.compileOrder([...definition.groups, ...definition.sorts]);
    const page = await this.recordsRepository.queryActiveRecords(
      tableId,
      input.limit,
      input.offset,
      Prisma.sql`(${searchPredicate}) AND (${filterPredicate})`,
      orderBy,
    );
    return { items: page.items, total: page.total, fields };
  }

  async validateDefinition(
    tableId: string,
    input: Pick<QueryRecordsDto, "filterConjunction" | "filters" | "sorts" | "groups">,
    fields: RecordField[],
    user: AuthUserDto,
  ): Promise<ValidatedQueryDefinition> {
    const conjunction = input.filterConjunction ?? "all";
    if (conjunction !== "all" && conjunction !== "any") {
      throw bad("INVALID_QUERY_CONFIGURATION", "Filter 组合方式必须为 all 或 any");
    }
    const filters = input.filters ?? [];
    const sorts = input.sorts ?? [];
    const groups = input.groups ?? [];
    if (filters.length > 20 || sorts.length > 5 || groups.length > MAX_VIEW_GROUPS) {
      throw bad("INVALID_QUERY_CONFIGURATION", "Filter、Sort 或 Group 数量超过限制");
    }
    const byId = new Map(fields.map((field) => [field.id, field]));
    const validatedFilters = await Promise.all(filters.map((filter) => this.validateFilter(tableId, filter, byId, user)));
    const validatedSorts = sorts.map((sort) => this.validateSort(sort, byId, "sort"));
    const validatedGroups = groups.map((group) => this.validateSort(group, byId, "group"));
    const sortIds = validatedSorts.map((entry) => entry.field.id);
    const groupIds = validatedGroups.map((entry) => entry.field.id);
    if (new Set(sortIds).size !== sortIds.length || new Set(groupIds).size !== groupIds.length) {
      throw bad("INVALID_QUERY_CONFIGURATION", "同一字段不能重复排序或分组");
    }
    const shared = sortIds.find((id) => groupIds.includes(id));
    if (shared) throw bad("INVALID_QUERY_CONFIGURATION", "同一字段不能同时排序和分组", { fieldId: shared });
    return { filterConjunction: conjunction, filters: validatedFilters, sorts: validatedSorts, groups: validatedGroups };
  }

  private async validateFilter(
    tableId: string,
    input: unknown,
    fields: Map<string, RecordField>,
    user: AuthUserDto,
  ): Promise<ValidatedFilter> {
    if (!isRecord(input)) throw bad("INVALID_FILTER", "筛选条件必须是对象");
    const keys = Object.keys(input);
    if (keys.some((key) => key !== "fieldId" && key !== "operator" && key !== "value")) {
      throw bad("INVALID_FILTER", "筛选条件包含未知字段");
    }
    if (typeof input.fieldId !== "string" || !UUID_PATTERN.test(input.fieldId)) {
      throw bad("INVALID_FILTER", "筛选字段不合法");
    }
    const field = fields.get(input.fieldId);
    if (!field || field.tableId !== tableId) throw bad("INVALID_FILTER", "筛选字段不存在、已删除或不属于数据表", { fieldId: input.fieldId });
    const operators = VIEW_FILTER_OPERATORS[field.fieldType as keyof typeof VIEW_FILTER_OPERATORS];
    if (!operators) throw bad("FILTER_FIELD_TYPE_NOT_SUPPORTED", "该字段类型暂不支持筛选", { fieldId: field.id, fieldType: field.fieldType });
    if (typeof input.operator !== "string" || !operators.includes(input.operator as never)) {
      throw bad("INVALID_FILTER", "该字段不支持指定筛选操作符", { fieldId: field.id });
    }
    const operator = input.operator;
    if (field.fieldType === "relation") {
      const config = this.relations.config(field);
      if (!user.isAdmin && !(await this.permissions.canViewTable(user.id, config.targetTableId))) {
        throw new ApiException(
          HttpStatus.FORBIDDEN,
          "RELATION_TARGET_FORBIDDEN",
          "当前视图包含你无权访问的关联筛选条件",
          { fieldId: field.id },
        );
      }
    }
    if (VALUELESS_OPERATORS.has(operator)) {
      if ("value" in input && input.value !== undefined && input.value !== null) throw bad("INVALID_FILTER", "该筛选操作符不接受值");
      return { field, operator };
    }
    if (!("value" in input)) throw bad("INVALID_FILTER", "筛选条件缺少值", { fieldId: field.id });
    const value = input.value;
    if (field.fieldType === "text" || field.fieldType === "long_text") {
      if (typeof value !== "string") throw bad("INVALID_FILTER", "文本筛选值必须是字符串", { fieldId: field.id });
    } else if (field.fieldType === "number" || field.fieldType === "currency") {
      if (typeof value !== "number" || !Number.isFinite(value)) throw bad("INVALID_FILTER", "数字筛选值必须是 JSON number", { fieldId: field.id });
    } else if (field.fieldType === "date") {
      const config = isRecord(field.config) ? field.config : {};
      if (!validDate(value, config.includeTime === true)) throw bad("INVALID_FILTER", "日期筛选值不符合字段格式", { fieldId: field.id });
    } else if (field.fieldType === "single_select") {
      if (typeof value !== "string" || !UUID_PATTERN.test(value)) throw bad("INVALID_FILTER", "单选筛选值必须是 Option UUID", { fieldId: field.id });
      await this.assertOptionIds(field.id, [value]);
    } else if (field.fieldType === "multi_select") {
      const ids = this.uuidArray(value, field.id);
      await this.assertOptionIds(field.id, ids);
    } else if (field.fieldType === "relation") {
      const ids = this.uuidArray(value, field.id);
      const config = this.relations.config(field);
      const targets = await this.recordsRepository.findRecordsByIds(ids);
      if (targets.length !== ids.length || targets.some((target) => target.tableId !== config.targetTableId)) {
        throw bad("INVALID_FILTER", "关联筛选目标不属于关联字段配置的数据表", { fieldId: field.id });
      }
    } else {
      throw bad("FILTER_FIELD_TYPE_NOT_SUPPORTED", "该字段类型暂不支持筛选", { fieldId: field.id });
    }
    return { field, operator, value: value as JsonValue };
  }

  private validateSort(input: unknown, fields: Map<string, RecordField>, kind: "sort" | "group"): ValidatedSort {
    const errorCode = kind === "sort" ? "INVALID_SORT" : "INVALID_GROUP";
    const unsupportedCode = kind === "sort" ? "SORT_FIELD_TYPE_NOT_SUPPORTED" : "GROUP_FIELD_TYPE_NOT_SUPPORTED";
    if (!isRecord(input) || Object.keys(input).some((key) => key !== "fieldId" && key !== "direction")) {
      throw bad(errorCode, "排序或分组条件必须包含 fieldId 和 direction");
    }
    if (typeof input.fieldId !== "string" || !UUID_PATTERN.test(input.fieldId)) throw bad(errorCode, "字段不合法");
    const field = fields.get(input.fieldId);
    if (!field) throw bad(errorCode, "字段不存在、已删除或不属于数据表", { fieldId: input.fieldId });
    const supported = kind === "sort" ? SORTABLE_FIELD_TYPES : GROUPABLE_FIELD_TYPES;
    if (!supported.includes(field.fieldType as never)) {
      throw bad(unsupportedCode, "该字段类型暂不支持排序或分组", { fieldId: field.id, fieldType: field.fieldType });
    }
    return { field, direction: direction(input.direction, errorCode) };
  }

  private uuidArray(value: unknown, fieldId: string): string[] {
    if (!Array.isArray(value) || value.length === 0 || value.some((entry) => typeof entry !== "string" || !UUID_PATTERN.test(entry))) {
      throw bad("INVALID_FILTER", "筛选值必须是非空 UUID 数组", { fieldId });
    }
    if (new Set(value).size !== value.length) throw bad("INVALID_FILTER", "筛选值不能包含重复 UUID", { fieldId });
    return value;
  }

  private async assertOptionIds(fieldId: string, optionIds: string[]): Promise<void> {
    const options = await this.recordsRepository.findOptionsByIds(optionIds);
    if (options.length !== optionIds.length || options.some((option) => option.fieldId !== fieldId)) {
      throw bad("INVALID_FILTER", "筛选 Option 不属于字段或不存在", { fieldId });
    }
  }

  private compileFilters(filters: ValidatedFilter[], conjunction: FilterConjunction): PrismaTypes.Sql {
    if (filters.length === 0) return Prisma.sql`TRUE`;
    const joiner = conjunction === "all" ? " AND " : " OR ";
    const clauses = filters.map((filter) => this.compileFilter(filter));
    return Prisma.sql`(${Prisma.join(clauses, joiner)})`;
  }

  private compileFilter(filter: ValidatedFilter): PrismaTypes.Sql {
    const fieldId = filter.field.id;
    const text = Prisma.sql`r.data ->> ${fieldId}`;
    const hasValue = Prisma.sql`r.data ? ${fieldId}`;
    if (filter.operator === "is_empty" && filter.field.fieldType === "multi_select") {
      return Prisma.sql`NOT (${hasValue}) OR jsonb_typeof(r.data -> ${fieldId}) <> 'array' OR jsonb_array_length(r.data -> ${fieldId}) = 0`;
    }
    if (filter.operator === "is_not_empty" && filter.field.fieldType === "multi_select") {
      return Prisma.sql`${hasValue} AND jsonb_typeof(r.data -> ${fieldId}) = 'array' AND jsonb_array_length(r.data -> ${fieldId}) > 0`;
    }
    if (filter.operator === "is_empty" && filter.field.fieldType === "relation") return this.compileRelationFilter(fieldId, filter.operator, []);
    if (filter.operator === "is_not_empty" && filter.field.fieldType === "relation") return this.compileRelationFilter(fieldId, filter.operator, []);
    if (filter.operator === "is_empty") return Prisma.sql`NOT (${hasValue}) OR COALESCE(${text}, '') = ''`;
    if (filter.operator === "is_not_empty") return Prisma.sql`${hasValue} AND COALESCE(${text}, '') <> ''`;
    if (filter.operator === "is_true") return Prisma.sql`r.data -> ${fieldId} = 'true'::jsonb`;
    if (filter.operator === "is_false") return Prisma.sql`r.data -> ${fieldId} = 'false'::jsonb`;
    if (filter.field.fieldType === "text" || filter.field.fieldType === "long_text") {
      const value = filter.value as string;
      const escaped = value.replace(/[\\%_]/g, (match) => `\\${match}`);
      const pattern = `%${escaped}%`;
      if (filter.operator === "equals") return Prisma.sql`LOWER(${text}) = LOWER(${value})`;
      if (filter.operator === "not_equals") return Prisma.sql`COALESCE(LOWER(${text}), '') <> LOWER(${value})`;
      if (filter.operator === "contains") return Prisma.sql`${text} ILIKE ${pattern} ESCAPE ${"\\"}`;
      return Prisma.sql`COALESCE(${text}, '') NOT ILIKE ${pattern} ESCAPE ${"\\"}`;
    }
    if (filter.field.fieldType === "number" || filter.field.fieldType === "currency") {
      const numeric = Prisma.sql`NULLIF(${text}, '')::numeric`;
      const value = filter.value as number;
      const comparisons: Record<string, PrismaTypes.Sql> = {
        equals: Prisma.sql`${numeric} = ${value}`,
        not_equals: Prisma.sql`${numeric} <> ${value}`,
        greater_than: Prisma.sql`${numeric} > ${value}`,
        greater_than_or_equal: Prisma.sql`${numeric} >= ${value}`,
        less_than: Prisma.sql`${numeric} < ${value}`,
        less_than_or_equal: Prisma.sql`${numeric} <= ${value}`,
      };
      return comparisons[filter.operator]!;
    }
    if (filter.field.fieldType === "date") {
      const config = isRecord(filter.field.config) ? filter.field.config : {};
      const date = config.includeTime === true
        ? Prisma.sql`NULLIF(${text}, '')::timestamptz`
        : Prisma.sql`NULLIF(${text}, '')::date`;
      const value = filter.value as string;
      const target = config.includeTime === true
        ? Prisma.sql`${value}::timestamptz`
        : Prisma.sql`${value}::date`;
      const comparisons: Record<string, PrismaTypes.Sql> = {
        equals: Prisma.sql`${date} = ${target}`,
        before: Prisma.sql`${date} < ${target}`,
        after: Prisma.sql`${date} > ${target}`,
        on_or_before: Prisma.sql`${date} <= ${target}`,
        on_or_after: Prisma.sql`${date} >= ${target}`,
      };
      return comparisons[filter.operator]!;
    }
    if (filter.field.fieldType === "single_select") {
      return filter.operator === "is"
        ? Prisma.sql`${text} = ${filter.value as string}`
        : Prisma.sql`COALESCE(${text}, '') <> ${filter.value as string}`;
    }
    if (filter.field.fieldType === "multi_select") {
      return this.compileJsonArrayFilter(Prisma.sql`r.data -> ${fieldId}`, filter.operator, filter.value as string[]);
    }
    if (filter.field.fieldType === "relation") {
      return this.compileRelationFilter(fieldId, filter.operator, filter.value as string[]);
    }
    throw bad("FILTER_FIELD_TYPE_NOT_SUPPORTED", "该字段类型暂不支持筛选");
  }

  private compileJsonArrayFilter(array: PrismaTypes.Sql, operator: string, values: string[]): PrismaTypes.Sql {
    const safeArray = Prisma.sql`CASE WHEN jsonb_typeof(${array}) = 'array' THEN ${array} ELSE '[]'::jsonb END`;
    const requested = Prisma.join(values);
    if (operator === "contains_any") return Prisma.sql`EXISTS (SELECT 1 FROM jsonb_array_elements_text(${safeArray}) AS element(value) WHERE element.value IN (${requested}))`;
    if (operator === "contains_all") return Prisma.sql`NOT EXISTS (SELECT 1 FROM unnest(ARRAY[${requested}]::text[]) AS requested(value) WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(${safeArray}) AS element(value) WHERE element.value = requested.value))`;
    if (operator === "contains_none") return Prisma.sql`NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(${safeArray}) AS element(value) WHERE element.value IN (${requested}))`;
    throw bad("INVALID_FILTER", "多选筛选操作符不合法");
  }

  private compileRelationFilter(fieldId: string, operator: string, values: string[]): PrismaTypes.Sql {
    const activeEdges = Prisma.sql`FROM record_relations AS relation WHERE relation.source_record_id = r.id AND relation.source_field_id = ${fieldId}::uuid AND relation.deleted_at IS NULL`;
    if (operator === "is_empty") return Prisma.sql`NOT EXISTS (SELECT 1 ${activeEdges})`;
    if (operator === "is_not_empty") return Prisma.sql`EXISTS (SELECT 1 ${activeEdges})`;
    const requested = Prisma.join(values);
    if (operator === "contains_any") return Prisma.sql`EXISTS (SELECT 1 ${activeEdges} AND relation.target_record_id IN (${requested}))`;
    if (operator === "contains_none") return Prisma.sql`NOT EXISTS (SELECT 1 ${activeEdges} AND relation.target_record_id IN (${requested}))`;
    if (operator === "contains_all") return Prisma.sql`NOT EXISTS (SELECT 1 FROM unnest(ARRAY[${requested}]::uuid[]) AS requested(id) WHERE NOT EXISTS (SELECT 1 ${activeEdges} AND relation.target_record_id = requested.id))`;
    throw bad("INVALID_FILTER", "关联筛选操作符不合法");
  }

  private compileOrder(entries: ValidatedSort[]): PrismaTypes.Sql {
    const fragments: PrismaTypes.Sql[] = [];
    for (const entry of entries) {
      const fieldId = entry.field.id;
      const direction = entry.direction === "asc" ? Prisma.sql`ASC` : Prisma.sql`DESC`;
      const text = Prisma.sql`r.data ->> ${fieldId}`;
      if (entry.field.fieldType === "relation") {
        const relationLabel = Prisma.sql`(
          SELECT string_agg(
            LOWER(COALESCE(target.data ->> target_table.primary_field_id::text, target.id::text)),
            ${"\u001f"}
            ORDER BY relation.position ASC, relation.created_at ASC, relation.id ASC
          )
          FROM record_relations AS relation
          JOIN records AS target ON target.id = relation.target_record_id
          JOIN data_tables AS target_table ON target_table.id = target.table_id
          WHERE relation.source_record_id = r.id
            AND relation.source_field_id = ${fieldId}::uuid
            AND relation.deleted_at IS NULL
        )`;
        fragments.push(
          Prisma.sql`CASE WHEN ${relationLabel} IS NOT NULL THEN 0 ELSE 1 END ASC`,
          Prisma.sql`${relationLabel} ${direction} NULLS LAST`,
        );
        continue;
      }
      const nonBlank = entry.field.fieldType === "checkbox"
        ? Prisma.sql`r.data ? ${fieldId}`
        : entry.field.fieldType === "number" || entry.field.fieldType === "currency" || entry.field.fieldType === "date"
          ? Prisma.sql`r.data ? ${fieldId} AND NULLIF(${text}, '') IS NOT NULL`
          : Prisma.sql`r.data ? ${fieldId} AND COALESCE(${text}, '') <> ''`;
      fragments.push(Prisma.sql`CASE WHEN ${nonBlank} THEN 0 ELSE 1 END ASC`);
      if (entry.field.fieldType === "number" || entry.field.fieldType === "currency") {
        fragments.push(Prisma.sql`NULLIF(${text}, '')::numeric ${direction} NULLS LAST`);
      } else if (entry.field.fieldType === "date") {
        const config = isRecord(entry.field.config) ? entry.field.config : {};
        fragments.push(config.includeTime === true
          ? Prisma.sql`NULLIF(${text}, '')::timestamptz ${direction} NULLS LAST`
          : Prisma.sql`NULLIF(${text}, '')::date ${direction} NULLS LAST`);
      } else if (entry.field.fieldType === "checkbox") {
        fragments.push(Prisma.sql`(r.data -> ${fieldId})::text ${direction} NULLS LAST`);
      } else if (entry.field.fieldType === "single_select") {
        fragments.push(
          Prisma.sql`(SELECT option.position FROM field_options AS option WHERE option.field_id = ${fieldId}::uuid AND option.id::text = ${text} LIMIT 1) ${direction} NULLS LAST`,
          Prisma.sql`(SELECT LOWER(option.label) FROM field_options AS option WHERE option.field_id = ${fieldId}::uuid AND option.id::text = ${text} LIMIT 1) ${direction} NULLS LAST`,
        );
      } else {
        fragments.push(
          Prisma.sql`LOWER(${text}) ${direction} NULLS LAST`,
          Prisma.sql`${text} ${direction} NULLS LAST`,
        );
      }
    }
    fragments.push(Prisma.sql`r.created_at ASC`, Prisma.sql`r.id ASC`);
    return Prisma.join(fragments, ", ");
  }

  private relationTargetIds(fields: RecordField[]): string[] {
    return [...new Set(fields.filter((field) => field.fieldType === "relation").flatMap((field) => {
      try { return [this.relations.config(field).targetTableId]; } catch { return []; }
    }))];
  }
}
