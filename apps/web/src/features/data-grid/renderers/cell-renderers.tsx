import { CheckCircleFilled, ClockCircleOutlined, PaperClipOutlined, WarningFilled, WarningOutlined } from "@ant-design/icons";
import { Checkbox, Tag, Tooltip } from "antd";
import type { ComputedFieldError, FieldType, FieldDefinition, FormulaRuntimeError, JsonValue, RelationDisplayState } from "@internal-multitable/shared";
import type { ReactNode } from "react";

import { attachmentValues } from "../attachments";
import { participantStatusDisplayLabel } from "../participant-status";

interface RendererProps {
  field: FieldDefinition;
  value: JsonValue | undefined;
  relationDisplay?: RelationDisplayState;
  formulaError?: FormulaRuntimeError;
  computedAccessible?: boolean;
  computedError?: ComputedFieldError;
  readOnlyEmptyAttachments?: boolean;
}

type Renderer = (props: RendererProps) => ReactNode;

const optionColors: Record<string, string> = {
  blue: "blue",
  cyan: "cyan",
  gold: "gold",
  green: "green",
  lime: "lime",
  magenta: "magenta",
  orange: "orange",
  purple: "purple",
  red: "red",
  volcano: "volcano",
};

function textValue(value: JsonValue | undefined): string {
  return typeof value === "string" ? value : "";
}

function optionTag(field: FieldDefinition, optionId: string): ReactNode {
  const option = field.options.find((candidate) => candidate.id === optionId);
  if (!option) return <Tag className="grid-option-unknown">未知选项</Tag>;
  if (option.isDeleted) {
    return <Tag className="grid-option-deleted">已删除：{option.label}</Tag>;
  }
  const participantLabel = field.name === "参编状态" ? participantStatusDisplayLabel(option.label) : option.label;
  const participantTone = field.name === "参编状态"
    ? option.label === "已签合同且已参编" || option.label === "已参编已签合同"
      ? "status-success"
      : option.label === "已参编未签合同"
        ? "status-warning"
        : option.label === "已签合同但未列入参编名单"
          ? "status-danger"
          : ""
    : "";
  const paymentClass = field.name === "付款状态"
    ? option.label === "已付清"
      ? " business-status-tag status-success"
      : option.label === "部分付款"
        ? " business-status-tag status-warning"
        : " business-status-tag status-danger"
    : "";
  const participantClass = field.name === "参编状态"
    ? participantTone ? ` business-status-tag ${participantTone}` : ""
    : "";
  const participantIcon = participantTone === "status-success"
    ? <CheckCircleFilled aria-hidden="true" />
    : participantTone === "status-warning"
      ? <ClockCircleOutlined aria-hidden="true" />
      : participantTone === "status-danger"
        ? <WarningFilled aria-hidden="true" />
        : null;
  return (
    <Tag
      className={[paymentClass, participantClass, participantTone ? "participant-status-tag" : ""].join(" ").trim() || undefined}
      color={paymentClass || participantClass ? undefined : option.color ? optionColors[option.color] : undefined}
      title={field.name === "参编状态" ? option.label : undefined}
    >
      {participantTone ? (
        <span className={`participant-status-content ${participantTone}`}>
          <span className="participant-status-icon">{participantIcon}</span>
          <span className={`participant-status-label ${participantTone}`}>{participantLabel}</span>
        </span>
      ) : participantLabel}
    </Tag>
  );
}

const textRenderer: Renderer = ({ value }) => {
  const text = textValue(value);
  return text ? (
    <Tooltip title={text} mouseEnterDelay={0.6}>
      <span className="grid-cell-text">{text}</span>
    </Tooltip>
  ) : null;
};

const longTextRenderer: Renderer = ({ value }) => {
  const text = textValue(value);
  return text ? (
    <Tooltip title={<span className="grid-long-tooltip">{text}</span>} mouseEnterDelay={0.6}>
      <span className="grid-cell-text grid-cell-long-text">{text}</span>
    </Tooltip>
  ) : null;
};

const numberRenderer: Renderer = ({ field, value }) => {
  if (typeof value !== "number") return null;
  const precision = typeof field.config.precision === "number" ? field.config.precision : 0;
  return <span className="grid-cell-number">{formatNumber(value, precision)}</span>;
};

function formatNumber(value: number, precision: number): string {
  return new Intl.NumberFormat("zh-CN", {
    minimumFractionDigits: precision,
    maximumFractionDigits: precision,
    useGrouping: true,
  }).format(value);
}

const currencyRenderer: Renderer = ({ field, value }) => {
  if (typeof value !== "number") return null;
  const precision = typeof field.config.precision === "number" ? field.config.precision : 2;
  const currency = typeof field.config.currency === "string" ? field.config.currency : "CNY";
  return <span className="grid-cell-number">{formatCurrency(value, currency, precision)}</span>;
};

function formatCurrency(value: number, currency: string, precision: number): string {
  try {
    return new Intl.NumberFormat("zh-CN", {
      style: "currency",
      currency,
      minimumFractionDigits: precision,
      maximumFractionDigits: precision,
    }).format(value);
  } catch {
    return `${currency} ${value.toFixed(precision)}`;
  }
}

const dateRenderer: Renderer = ({ field, value }) => {
  if (typeof value !== "string") return null;
  if (field.config.includeTime === true) {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toLocaleString("zh-CN", { hour12: false }) : value;
  }
  return field.config.format === "YYYY/MM/DD" ? value.replaceAll("-", "/") : value;
};

const checkboxRenderer: Renderer = ({ value }) => (
  <Checkbox checked={value === true} tabIndex={-1} aria-label={value === true ? "已勾选" : "未勾选"} />
);

const singleSelectRenderer: Renderer = ({ field, value }) =>
  typeof value === "string" ? optionTag(field, value) : null;

const multiSelectRenderer: Renderer = ({ field, value }) =>
  Array.isArray(value) ? (
    <span className="grid-option-list">
      {value.map((optionId) =>
        typeof optionId === "string" ? <span key={optionId}>{optionTag(field, optionId)}</span> : null,
      )}
    </span>
  ) : null;

const attachmentRenderer: Renderer = ({ value, readOnlyEmptyAttachments }) => {
  const attachments = attachmentValues(value);
  if (attachments.length === 0) {
    return readOnlyEmptyAttachments
      ? <span className="grid-attachment-empty">—</span>
      : <span className="grid-attachment-empty"><PaperClipOutlined /> <span>添加附件</span></span>;
  }
  const first = attachments[0]!;
  return (
    <span className="grid-attachment-list" title={attachments.map((attachment) => attachment.name).join("\n")}>
      {first.available ? <PaperClipOutlined /> : <WarningOutlined className="grid-attachment-missing" />}
      <span className={first.available ? "grid-attachment-name" : "grid-attachment-missing"}>{first.name}</span>
      {attachments.length > 1 ? <Tag>+{attachments.length - 1}</Tag> : null}
    </span>
  );
};

const relationRenderer: Renderer = ({ field, relationDisplay }) => {
  if (relationDisplay && !relationDisplay.accessible) return <span className="grid-relation-chip">无权查看</span>;
  const values = relationDisplay?.values ?? [];
  if (values.length === 0) return null;
  const visible = values.slice(0, 3);
  const tone = field.name === "已签约参编单位"
    ? " success"
    : field.name === "未签约参编单位"
      ? " warning"
      : field.name === "已签合同未列入参编名单单位"
        ? " danger"
        : "";
  return (
    <span className="grid-relation-list">
      {visible.map((entry) => (
        <Tooltip
          key={entry.recordId}
          title={entry.isDeleted ? `已删除记录：${entry.label}` : entry.label}
          mouseEnterDelay={0.6}
        >
          <span className={`grid-relation-chip${tone}${entry.isDeleted ? " grid-relation-deleted" : ""}`}>
            {entry.isDeleted ? `已删除记录：${entry.label}` : entry.label}
          </span>
        </Tooltip>
      ))}
      {values.length > visible.length ? (
        <Tooltip title={values.slice(visible.length).map((entry) => entry.label).join("；")}>
          <span className={`grid-relation-chip grid-relation-more${tone}`}>+ {values.length - visible.length}</span>
        </Tooltip>
      ) : null}
    </span>
  );
};

const formulaRenderer: Renderer = (props) => {
  if (props.formulaError) {
    return (
      <Tooltip title={props.formulaError.message}>
        <span className="grid-formula-error">#ERROR!</span>
      </Tooltip>
    );
  }
  const resultType = props.field.config.resultType;
  if (resultType === "number") return numberRenderer(props);
  if (resultType === "currency") return currencyRenderer(props);
  if (resultType === "date") return dateRenderer(props);
  if (resultType === "checkbox") return <Checkbox checked={props.value === true} disabled tabIndex={-1} aria-label={props.value === true ? "已勾选" : "未勾选"} />;
  return textRenderer(props);
};

function computedText(field: FieldDefinition, value: JsonValue): string {
  if (value === null) return "（空）";
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  const meta = field.computedMeta;
  if (typeof value === "number" && meta?.resultType === "number") {
    return formatNumber(value, meta.precision ?? 0);
  }
  if (typeof value === "number" && meta?.resultType === "currency") {
    return formatCurrency(value, meta.currency ?? "CNY", meta.precision ?? 2);
  }
  if (typeof value === "string" && meta?.resultType === "date") {
    return meta.format === "YYYY/MM/DD" ? value.replaceAll("-", "/") : value;
  }
  return String(value);
}

function computedClipboardText(value: JsonValue): string {
  if (value === null) return "（空）";
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  return String(value);
}

function computedScalar(props: RendererProps, value: JsonValue | undefined): ReactNode {
  const meta = props.field.computedMeta;
  const field = { ...props.field, config: meta ?? {} };
  if (meta?.resultType === "number") return numberRenderer({ ...props, field, value });
  if (meta?.resultType === "currency") return currencyRenderer({ ...props, field, value });
  if (meta?.resultType === "date") return dateRenderer({ ...props, field, value });
  if (meta?.resultType === "checkbox") {
    return <Checkbox checked={value === true} disabled tabIndex={-1} aria-label={value === true ? "已勾选" : "未勾选"} />;
  }
  return textRenderer({ ...props, value });
}

const computedRenderer: Renderer = (props) => {
  if (props.computedAccessible === false || props.field.computedMeta?.accessible === false) return <Tag>无权查看</Tag>;
  if (props.computedError) {
    return <Tooltip title={props.computedError.message}><span className="grid-formula-error">#ERROR!</span></Tooltip>;
  }
  if (!Array.isArray(props.value)) return computedScalar(props, props.value);
  const rendered = props.value.map((value, index) => <Tag key={`${index}:${String(value)}`}>{computedText(props.field, value)}</Tag>);
  if (rendered.length <= 3) return <span className="grid-option-list">{rendered}</span>;
  return <Tooltip title={props.value.map((value) => computedText(props.field, value)).join("; ")}><span className="grid-option-list">{rendered.slice(0, 3)}<Tag>+{rendered.length - 3}</Tag></span></Tooltip>;
};

export const cellRendererRegistry: Record<FieldType, Renderer> = {
  text: textRenderer,
  long_text: longTextRenderer,
  number: numberRenderer,
  currency: currencyRenderer,
  date: dateRenderer,
  checkbox: checkboxRenderer,
  single_select: singleSelectRenderer,
  multi_select: multiSelectRenderer,
  attachment: attachmentRenderer,
  relation: relationRenderer,
  lookup: computedRenderer,
  formula: formulaRenderer,
  rollup: computedRenderer,
};

export function renderCellValue(field: FieldDefinition, value: JsonValue | undefined, relationDisplay?: RelationDisplayState, formulaError?: FormulaRuntimeError, computedAccessible?: boolean, computedError?: ComputedFieldError, readOnlyEmptyAttachments?: boolean): ReactNode {
  return cellRendererRegistry[field.fieldType]({ field, value, relationDisplay, formulaError, computedAccessible, computedError, readOnlyEmptyAttachments });
}

export function serializeCellValue(
  field: FieldDefinition,
  value: JsonValue | undefined,
  relationDisplay?: RelationDisplayState,
  formulaError?: FormulaRuntimeError,
  computedAccessible?: boolean,
  computedError?: ComputedFieldError,
): string {
  if (field.fieldType === "relation") {
    if (!relationDisplay?.accessible) return "";
    return relationDisplay.values
      .map((entry) => entry.label.startsWith("未知关联记录 ") ? "" : entry.label)
      .filter(Boolean)
      .join("; ");
  }
  if (field.fieldType === "formula") {
    if (formulaError) return "#ERROR!";
    if (value === null || value === undefined) return "";
    if (field.config.resultType === "checkbox") return value === true ? "TRUE" : "FALSE";
    return typeof value === "string" || typeof value === "number" ? String(value) : "";
  }
  if (field.fieldType === "lookup" || field.fieldType === "rollup") {
    if (computedAccessible === false || field.computedMeta?.accessible === false) return "";
    if (computedError) return "#ERROR!";
    if (Array.isArray(value)) return value.map(computedClipboardText).join("; ");
    return value === null || value === undefined ? "" : computedClipboardText(value);
  }
  if (field.fieldType === "attachment") {
    return attachmentValues(value).map((attachment) => attachment.name).join("; ");
  }
  if (value === null || value === undefined) return "";
  if (field.fieldType === "checkbox") return value === true ? "TRUE" : "FALSE";
  if (field.fieldType === "number" || field.fieldType === "currency") {
    return typeof value === "number" ? String(value) : "";
  }
  if (field.fieldType === "single_select" && typeof value === "string") {
    const option = field.options.find((candidate) => candidate.id === value);
    if (!option) return "未知选项";
    return option.isDeleted ? `已删除：${option.label}` : option.label;
  }
  if (field.fieldType === "multi_select" && Array.isArray(value)) {
    return value
      .flatMap((optionId) => {
        if (typeof optionId !== "string") return [];
        const option = field.options.find((candidate) => candidate.id === optionId);
        if (!option) return ["未知选项"];
        return [option.isDeleted ? `已删除：${option.label}` : option.label];
      })
      .join("; ");
  }
  return typeof value === "string" ? value : String(value);
}
