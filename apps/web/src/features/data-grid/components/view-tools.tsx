"use client";

import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  DeleteOutlined,
  EyeInvisibleOutlined,
  EyeOutlined,
  PlusOutlined,
  PushpinOutlined,
} from "@ant-design/icons";
import {
  Button,
  DatePicker,
  Divider,
  Drawer,
  Input,
  InputNumber,
  Radio,
  Select,
  Space,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import dayjs from "dayjs";
import type { ConditionalFillRule, FieldDefinition, FillColor, FilterOperator, JsonValue, ViewFilter, ViewGroup, ViewSort } from "@internal-multitable/shared";
import { FILL_COLORS, GROUPABLE_FIELD_TYPES, MAX_VIEW_GROUPS, SORTABLE_FIELD_TYPES, VIEW_FILTER_OPERATORS } from "@internal-multitable/shared";
import { useEffect, useMemo, useState } from "react";

import { fieldsApi } from "../../../services/api-client";
import { participantStatusDisplayLabel } from "../participant-status";
import { effectiveAllFieldOrder, effectiveFieldOrder, type EffectiveViewDefinition } from "../view-definition";

type ToolKind = "filter" | "sort" | "group" | "fields" | "fill" | null;

interface ViewToolsProps {
  fields: FieldDefinition[];
  definition: EffectiveViewDefinition;
  open: ToolKind;
  onClose(): void;
  onChange(definition: EffectiveViewDefinition): void;
}

const filterLabels: Record<string, string> = {
  equals: "等于",
  not_equals: "不等于",
  contains: "包含",
  not_contains: "不包含",
  is_empty: "为空",
  is_not_empty: "不为空",
  greater_than: "大于",
  greater_than_or_equal: "大于等于",
  less_than: "小于",
  less_than_or_equal: "小于等于",
  before: "早于",
  after: "晚于",
  on_or_before: "不晚于",
  on_or_after: "不早于",
  is_true: "已勾选",
  is_false: "未勾选",
  is: "是",
  is_not: "不是",
  contains_any: "包含任意",
  contains_all: "包含全部",
  contains_none: "不包含",
};

const sortable = new Set<string>(SORTABLE_FIELD_TYPES);
const groupable = new Set<string>(GROUPABLE_FIELD_TYPES);
const valueless = new Set(["is_empty", "is_not_empty", "is_true", "is_false"]);
const fillFieldNames = new Set(["参编状态", "付款状态", "合同金额", "累计到账金额", "已支付金额", "剩余应收", "未支付金额", "签约日期", "签订时间"]);
const fillColorLabels: Record<FillColor, string> = { red: "浅红", yellow: "浅黄", blue: "浅蓝", green: "浅绿", gray: "浅灰" };

function fieldsFor(filters: boolean, fields: FieldDefinition[]): FieldDefinition[] {
  if (filters) return fields.filter((field) => field.fieldType in VIEW_FILTER_OPERATORS);
  return fields;
}

function initialOperator(field: FieldDefinition): FilterOperator {
  const operators = VIEW_FILTER_OPERATORS[field.fieldType as keyof typeof VIEW_FILTER_OPERATORS]!;
  return (operators.includes("is_empty" as never) ? "is_empty" : operators[0]) as FilterOperator;
}

function initialFillRule(field: FieldDefinition, index: number): ConditionalFillRule {
  const operators = VIEW_FILTER_OPERATORS[field.fieldType as keyof typeof VIEW_FILTER_OPERATORS] ?? [];
  const operator = (field.fieldType === "single_select" ? "is" : operators[0]) as FilterOperator;
  const exception = field.name === "参编状态"
    ? field.options.find((option) => option.label === "已签合同但未列入参编名单")
    : undefined;
  return {
    id: `fill-${Date.now()}-${index}`,
    fieldId: field.id,
    operator,
    ...(exception ? { value: exception.id } : {}),
    color: "red",
  };
}

function optionDisplayLabel(field: FieldDefinition, label: string): string {
  return field.name === "参编状态" ? participantStatusDisplayLabel(label) : label;
}

function clone(definition: EffectiveViewDefinition): EffectiveViewDefinition {
  return {
    config: {
      ...definition.config,
      hiddenFieldIds: [...definition.config.hiddenFieldIds],
      fieldOrder: [...definition.config.fieldOrder],
      columnWidths: { ...definition.config.columnWidths },
      frozenFieldIds: [...definition.config.frozenFieldIds],
      searchMode: definition.config.searchMode,
      fillRules: definition.config.fillRules.map((rule) => ({ ...rule })),
      groupAggregations: { ...definition.config.groupAggregations },
      expandedGroupKeys: [...(definition.config.expandedGroupKeys ?? [])],
      showGroupRecordCount: definition.config.showGroupRecordCount !== false,
    },
    filters: definition.filters.map((filter) => ({ ...filter })),
    sorts: definition.sorts.map((sort) => ({ ...sort })),
    groups: definition.groups.map((group) => ({ ...group })),
  };
}

function RelationValueEditor({ field, value, onChange }: { field: FieldDefinition; value: JsonValue | undefined; onChange(value: string[]): void }) {
  const [options, setOptions] = useState<Array<{ recordId: string; label: string; isDeleted: boolean }>>([]);
  const ids = useMemo(
    () => Array.isArray(value)
      ? value.filter((id): id is string => typeof id === "string")
      : [],
    [value],
  );
  useEffect(() => {
    const controller = new AbortController();
    void fieldsApi.relationOptions(
      field.id,
      { limit: 100, offset: 0, includeRecordIds: ids },
      controller.signal,
    )
      .then((result) => setOptions([
        ...result.selectedItems,
        ...result.items.filter(
          (option) => !result.selectedItems.some(
            (selected) => selected.recordId === option.recordId,
          ),
        ),
      ]))
      .catch(() => undefined);
    return () => controller.abort();
  }, [field.id, ids]);
  return <Select aria-label={`${field.name}关联筛选值`} mode="multiple" allowClear value={ids} options={options.map((option) => ({ value: option.recordId, label: option.isDeleted ? `已删除记录：${option.label}` : option.label, disabled: option.isDeleted }))} onChange={onChange} />;
}

function FilterValueEditor({ field, filter, onChange }: { field: FieldDefinition; filter: ViewFilter; onChange(value: JsonValue): void }) {
  if (valueless.has(filter.operator)) return null;
  if (field.fieldType === "number" || field.fieldType === "currency") {
    return <InputNumber aria-label={`${field.name}筛选值`} value={typeof filter.value === "number" ? filter.value : undefined} onChange={(value) => onChange(value ?? 0)} />;
  }
  if (field.fieldType === "date") {
    const value = typeof filter.value === "string" ? dayjs(filter.value) : undefined;
    const includeTime = field.config.includeTime === true;
    return <DatePicker aria-label={`${field.name}筛选值`} showTime={includeTime} value={value} onChange={(date) => onChange(date ? (includeTime ? date.toISOString() : date.format("YYYY-MM-DD")) : "")} />;
  }
  if (field.fieldType === "single_select") {
    return <Select aria-label={`${field.name}筛选值`} value={typeof filter.value === "string" ? filter.value : undefined} options={field.options.map((option) => ({ value: option.id, label: option.isDeleted ? `已删除：${option.label}` : optionDisplayLabel(field, option.label), disabled: option.isDeleted }))} onChange={onChange} />;
  }
  if (field.fieldType === "multi_select") {
    return <Select aria-label={`${field.name}筛选值`} mode="multiple" value={Array.isArray(filter.value) ? filter.value : []} options={field.options.map((option) => ({ value: option.id, label: option.isDeleted ? `已删除：${option.label}` : optionDisplayLabel(field, option.label), disabled: option.isDeleted }))} onChange={onChange} />;
  }
  if (field.fieldType === "relation") return <RelationValueEditor field={field} value={filter.value} onChange={onChange} />;
  return <Input aria-label={`${field.name}筛选值`} value={typeof filter.value === "string" ? filter.value : ""} onChange={(event) => onChange(event.target.value)} />;
}

function RulesEditor({ kind, fields, rules, excludedFieldIds, onChange }: { kind: "sort" | "group"; fields: FieldDefinition[]; rules: Array<ViewSort | ViewGroup>; excludedFieldIds: Set<string>; onChange(rules: Array<ViewSort | ViewGroup>): void }) {
  const supported = fields.filter((field) => (kind === "sort" ? sortable : groupable).has(field.fieldType) && !excludedFieldIds.has(field.id));
  const limit = kind === "sort" ? 5 : MAX_VIEW_GROUPS;
  return (
    <div className="view-rule-list">
      {rules.map((rule, index) => (
        <div className="view-rule-row" key={`${rule.fieldId}-${index}`}>
          <Tag>{index + 1}</Tag>
          <Select
            aria-label={`${kind === "sort" ? "排序" : "分组"}字段 ${index + 1}`}
            value={rule.fieldId}
            options={supported.filter((field) => field.id === rule.fieldId || !rules.some((entry, entryIndex) => entryIndex !== index && entry.fieldId === field.id)).map((field) => ({ value: field.id, label: field.name }))}
            onChange={(fieldId) => onChange(rules.map((item, itemIndex) => itemIndex === index ? { ...item, fieldId } : item))}
          />
          <Select
            aria-label={`${kind === "sort" ? "排序" : "分组"}方向 ${index + 1}`}
            value={rule.direction}
            options={[{ value: "asc", label: "升序" }, { value: "desc", label: "降序" }]}
            onChange={(direction) => onChange(rules.map((item, itemIndex) => itemIndex === index ? { ...item, direction } : item))}
          />
          <Tooltip title="移除"><Button aria-label="移除规则" type="text" icon={<DeleteOutlined />} onClick={() => onChange(rules.filter((_, itemIndex) => itemIndex !== index))} /></Tooltip>
        </div>
      ))}
      <Button
        icon={<PlusOutlined />}
        disabled={rules.length >= limit || supported.length === 0}
        onClick={() => {
          const field = supported.find((candidate) => !rules.some((rule) => rule.fieldId === candidate.id));
          if (field) onChange([...rules, { fieldId: field.id, direction: "asc" }]);
        }}
      >
        新增{kind === "sort" ? "排序" : "分组"}
      </Button>
    </div>
  );
}

export function ViewTools(props: ViewToolsProps) {
  const { fields, definition, open, onClose, onChange } = props;
  const ordered = useMemo(() => effectiveAllFieldOrder(fields, definition.config), [definition.config, fields]);
  const title = open === "filter" ? "筛选" : open === "sort" ? "排序" : open === "group" ? "分组" : open === "fill" ? "设置填色条件" : "字段";
  const update = (mutate: (next: EffectiveViewDefinition) => void): void => {
    const next = clone(definition);
    mutate(next);
    onChange(next);
  };
  return (
    <Drawer rootClassName="workspace-view-drawer" title={title} open={open !== null} width={440} onClose={onClose} destroyOnClose={false}>
      {open === "filter" ? (
        <div className="view-rule-list">
          <Radio.Group
            aria-label="筛选条件组合"
            value={definition.config.filterConjunction}
            onChange={(event) => update((next) => { next.config.filterConjunction = event.target.value; })}
            options={[{ value: "all", label: "满足全部条件" }, { value: "any", label: "满足任一条件" }]}
          />
          <Divider />
          {definition.filters.map((filter, index) => {
            const field = fields.find((candidate) => candidate.id === filter.fieldId) ?? fieldsFor(true, fields)[0];
            if (!field) return null;
            const operators = VIEW_FILTER_OPERATORS[field.fieldType as keyof typeof VIEW_FILTER_OPERATORS] ?? [];
            return (
              <div className="view-filter-row" key={`${filter.fieldId}-${index}`}>
                <Select aria-label={`筛选字段 ${index + 1}`} value={field.id} options={fieldsFor(true, fields).map((candidate) => ({ value: candidate.id, label: candidate.name }))} onChange={(fieldId) => update((next) => { const selected = fields.find((candidate) => candidate.id === fieldId)!; next.filters[index] = { fieldId, operator: initialOperator(selected) }; })} />
                <Select aria-label={`筛选操作 ${index + 1}`} value={filter.operator} options={operators.map((operator) => ({ value: operator, label: filterLabels[operator] ?? operator }))} onChange={(operator) => update((next) => { next.filters[index] = { fieldId: field.id, operator: operator as FilterOperator }; })} />
                <FilterValueEditor field={field} filter={filter} onChange={(value) => update((next) => { next.filters[index] = { ...next.filters[index]!, value }; })} />
                <Tooltip title="移除"><Button aria-label="移除筛选" type="text" icon={<DeleteOutlined />} onClick={() => update((next) => { next.filters.splice(index, 1); })} /></Tooltip>
              </div>
            );
          })}
          <Button icon={<PlusOutlined />} disabled={definition.filters.length >= 20 || fieldsFor(true, fields).length === 0} onClick={() => update((next) => { const field = fieldsFor(true, fields)[0]!; next.filters.push({ fieldId: field.id, operator: initialOperator(field) }); })}>新增条件</Button>
        </div>
      ) : null}
      {open === "sort" ? <RulesEditor kind="sort" fields={fields} rules={definition.sorts} excludedFieldIds={new Set(definition.groups.map((group) => group.fieldId))} onChange={(rules) => update((next) => { next.sorts = rules as ViewSort[]; })} /> : null}
      {open === "group" ? (
        <RulesEditor kind="group" fields={fields} rules={definition.groups} excludedFieldIds={new Set(definition.sorts.map((sort) => sort.fieldId))} onChange={(rules) => update((next) => { next.groups = rules as ViewGroup[]; })} />
      ) : null}
      {open === "fill" ? (
        <div className="view-rule-list fill-rule-list">
          {definition.config.fillRules.map((rule, index) => {
            const supportedFields = fields.filter((field) => fillFieldNames.has(field.name) && field.fieldType in VIEW_FILTER_OPERATORS);
            const field = fields.find((candidate) => candidate.id === rule.fieldId) ?? supportedFields[0];
            if (!field) return null;
            const operators = VIEW_FILTER_OPERATORS[field.fieldType as keyof typeof VIEW_FILTER_OPERATORS] ?? [];
            const filter: ViewFilter = { fieldId: rule.fieldId, operator: rule.operator, ...(rule.value === undefined ? {} : { value: rule.value }) };
            return (
              <div className="view-filter-row fill-rule-row" key={rule.id}>
                <Select
                  aria-label={`填色字段 ${index + 1}`}
                  value={field.id}
                  options={supportedFields.map((candidate) => ({ value: candidate.id, label: candidate.name }))}
                  onChange={(fieldId) => update((next) => {
                    const selected = fields.find((candidate) => candidate.id === fieldId)!;
                    next.config.fillRules[index] = initialFillRule(selected, index);
                  })}
                />
                <Select
                  aria-label={`填色操作 ${index + 1}`}
                  value={rule.operator}
                  options={operators.map((operator) => ({ value: operator, label: filterLabels[operator] ?? operator }))}
                  onChange={(operator) => update((next) => { next.config.fillRules[index] = { ...rule, operator: operator as FilterOperator, value: undefined }; })}
                />
                <FilterValueEditor field={field} filter={filter} onChange={(value) => update((next) => { next.config.fillRules[index] = { ...rule, value }; })} />
                <Select
                  aria-label={`填色颜色 ${index + 1}`}
                  value={rule.color}
                  options={FILL_COLORS.map((color) => ({ value: color, label: <span className={`fill-color-option fill-${color}`}>{fillColorLabels[color]}</span> }))}
                  onChange={(color) => update((next) => { next.config.fillRules[index] = { ...rule, color }; })}
                />
                <Tooltip title="移除"><Button aria-label="移除填色条件" type="text" icon={<DeleteOutlined />} onClick={() => update((next) => { next.config.fillRules.splice(index, 1); })} /></Tooltip>
              </div>
            );
          })}
          <Button
            icon={<PlusOutlined />}
            disabled={definition.config.fillRules.length >= 20 || !fields.some((field) => fillFieldNames.has(field.name) && field.fieldType in VIEW_FILTER_OPERATORS)}
            onClick={() => update((next) => {
              const supported = fields.filter((field) => fillFieldNames.has(field.name) && field.fieldType in VIEW_FILTER_OPERATORS);
              const participant = supported.find((field) => field.name === "参编状态") ?? supported[0];
              if (participant) next.config.fillRules.push(initialFillRule(participant, next.config.fillRules.length));
            })}
          >
            添加条件
          </Button>
          <Typography.Text type="secondary">满足任一条件时对整行填色。</Typography.Text>
        </div>
      ) : null}
      {open === "fields" ? (
        <div className="view-fields-panel">
          {ordered.map((field, index) => {
            const hidden = definition.config.hiddenFieldIds.includes(field.id);
            const frozen = definition.config.frozenFieldIds.includes(field.id);
            return (
              <div className="view-field-row" key={field.id}>
                <span className="view-field-name">{field.name}</span>
                <Space size={2}>
                  <Tooltip title={hidden ? "显示字段" : "隐藏字段"}><Button aria-label={`${hidden ? "显示" : "隐藏"}${field.name}`} type="text" icon={hidden ? <EyeOutlined /> : <EyeInvisibleOutlined />} onClick={() => update((next) => { next.config.hiddenFieldIds = hidden ? next.config.hiddenFieldIds.filter((id) => id !== field.id) : [...next.config.hiddenFieldIds, field.id]; next.config.frozenFieldIds = next.config.frozenFieldIds.filter((id) => id !== field.id); })} /></Tooltip>
                  <Tooltip title="上移"><Button aria-label={`${field.name}上移`} type="text" disabled={index === 0} icon={<ArrowUpOutlined />} onClick={() => update((next) => { const order = effectiveAllFieldOrder(fields, next.config).map((item) => item.id); [order[index - 1], order[index]] = [order[index]!, order[index - 1]!]; next.config.fieldOrder = order; })} /></Tooltip>
                  <Tooltip title="下移"><Button aria-label={`${field.name}下移`} type="text" disabled={index === ordered.length - 1} icon={<ArrowDownOutlined />} onClick={() => update((next) => { const order = effectiveAllFieldOrder(fields, next.config).map((item) => item.id); [order[index], order[index + 1]] = [order[index + 1]!, order[index]!]; next.config.fieldOrder = order; })} /></Tooltip>
                  <Tooltip title={frozen ? "取消冻结" : "冻结到此列"}><Button aria-label={`${frozen ? "取消冻结" : "冻结到"}${field.name}`} type="text" disabled={hidden} icon={<PushpinOutlined />} onClick={() => update((next) => { const visible = effectiveFieldOrder(fields, next.config); const visibleIndex = visible.findIndex((item) => item.id === field.id); next.config.frozenFieldIds = frozen ? [] : visible.slice(0, visibleIndex + 1).map((item) => item.id); })} /></Tooltip>
                </Space>
              </div>
            );
          })}
          <Divider />
          <Typography.Text type="secondary">列宽可直接拖动表头右侧边缘调整。</Typography.Text>
        </div>
      ) : null}
    </Drawer>
  );
}
