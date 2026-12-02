"use client";

import {
  AlignLeftOutlined,
  CalendarOutlined,
  CalculatorOutlined,
  CheckOutlined,
  CheckSquareOutlined,
  DownOutlined,
  DollarOutlined,
  FileTextOutlined,
  FontSizeOutlined,
  FunctionOutlined,
  LinkOutlined,
  LockOutlined,
  MailOutlined,
  PaperClipOutlined,
  PhoneOutlined,
  PushpinOutlined,
  RightOutlined,
  TagsOutlined,
} from "@ant-design/icons";
import { flexRender, getCoreRowModel, useReactTable, type CellContext, type ColumnDef } from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Checkbox, Empty, Skeleton, Tooltip } from "antd";
import {
  isBasicEditableFieldType,
  type BatchWriteRecordCreate,
  type BatchWriteRecordUpdate,
  type AggregateSortKey,
  type FieldDefinition,
  type ConditionalFillRule,
  type JsonValue,
  type TableRecordDto,
  type ViewConfig,
} from "@internal-multitable/shared";
import {
  useCallback,
  createContext,
  useEffect,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  isValidElement,
  type ClipboardEvent,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { parseClipboardMatrix } from "../clipboard/clipboard-parser";
import { serializeClipboardMatrix } from "../clipboard/clipboard-serializer";
import {
  ClipboardValueError,
  parseClipboardCellForField,
  parseRelationClipboardCellForField,
} from "../clipboard/clipboard-value-parser";
import { fieldsApi } from "../../../services/api-client";
import { cellEditorRegistry } from "../editors/cell-editors";
import { EditorInteractionBoundary } from "../editors/editor-interaction-boundary";
import { participantStatusDisplayLabel } from "../participant-status";
import { renderCellValue, serializeCellValue } from "../renderers/cell-renderers";
import type { DataGridProps, EditCapability, GridCellCoordinate, GridCellId, GridEditingSession } from "../types";

const OVERSCAN = 15;
const GROUP_MENU_WIDTH = 204;
const GROUP_MENU_HEIGHT = 134;
const GROUP_STAT_MENU_WIDTH = 156;
const GROUP_STAT_MENU_HEIGHT = 104;
const GROUP_MENU_VIEWPORT_GAP = 8;
const GROUP_ROW_GAP = 6;
const ROW_GUTTER_WIDTH = 42;
export const MIN_COLUMN_WIDTH = 80;
export const MAX_COLUMN_WIDTH = 600;

const DEFAULT_VIEW_CONFIG: ViewConfig = {
  filterConjunction: "all",
  hiddenFieldIds: [],
  fieldOrder: [],
  columnWidths: {},
  frozenFieldIds: [],
  searchMode: "results_only",
  fillRules: [],
  groupAggregations: {},
  aggregateSort: undefined,
  expandedGroupKeys: [],
  showGroupRecordCount: true,
};

function fieldTypeIcon(field: FieldDefinition) {
  if (field.name === "电话") return <PhoneOutlined />;
  if (field.name === "邮箱") return <MailOutlined />;
  const icons = {
    text: <FontSizeOutlined />,
    long_text: <AlignLeftOutlined />,
    number: <CalculatorOutlined />,
    currency: <DollarOutlined />,
    date: <CalendarOutlined />,
    checkbox: <CheckSquareOutlined />,
    single_select: <TagsOutlined />,
    multi_select: <TagsOutlined />,
    attachment: <PaperClipOutlined />,
    relation: <LinkOutlined />,
    formula: <FunctionOutlined />,
    lookup: <FileTextOutlined />,
    rollup: <CalculatorOutlined />,
  };
  return icons[field.fieldType];
}

export function clampColumnWidth(value: number, fallback: number): number {
  const width = Number.isFinite(value) ? value : fallback;
  return Math.max(MIN_COLUMN_WIDTH, Math.min(MAX_COLUMN_WIDTH, Math.round(width)));
}

function estimatedTextWidth(value: string): number {
  return Array.from(value).reduce(
    (width, character) =>
      width + (character.codePointAt(0)! > 0xff ? 14 : 7.5),
    0,
  );
}

function renderedText(value: ReactNode): string {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(renderedText).join("");
  if (isValidElement<{ children?: ReactNode }>(value)) return renderedText(value.props.children);
  return "";
}

export function defaultFieldWidth(field: FieldDefinition): number {
  const typeWidth: Record<FieldDefinition["fieldType"], number> = {
    text: 168,
    long_text: 220,
    number: 116,
    currency: 144,
    date: 132,
    checkbox: 112,
    single_select: 132,
    multi_select: 180,
    attachment: 160,
    relation: 180,
    formula: 160,
    lookup: 180,
    rollup: 144,
  };
  const headerChromeWidth = 39 + (field.isPrimary ? 20 : 0) + (field.readonly ? 20 : 0);
  const headerWidth = Math.ceil(estimatedTextWidth(field.name) + headerChromeWidth);
  const optionWidth = field.fieldType === "single_select" || field.fieldType === "multi_select"
    ? Math.ceil(Math.max(0, ...field.options.map((option) => estimatedTextWidth(
      field.name === "参编状态" ? participantStatusDisplayLabel(option.label) : option.label,
    ))) + 38)
    : 0;
  return clampColumnWidth(Math.max(typeWidth[field.fieldType], headerWidth, optionWidth), typeWidth[field.fieldType]);
}

function fieldWidth(field: FieldDefinition, widths: Record<string, number>): number {
  const fallback = defaultFieldWidth(field);
  return clampColumnWidth(widths[field.id] ?? fallback, fallback);
}

interface GroupSummary {
  key: string;
  field: FieldDefinition;
  label: string;
  recordIndices: number[];
  sums: Array<{ fieldId: string; fieldName: string; value: number; aggregation: "none" | "sum" }>;
}

interface GroupMenuState {
  groupKey: string;
  anchorX: number;
  anchorY: number;
  left: number;
  top: number;
}

interface GroupStatMenuState {
  groupKey: string;
  kind: "recordCount" | "aggregation";
  fieldId?: string;
  anchorX: number;
  anchorY: number;
  left: number;
  top: number;
}

interface GroupColumnLayout {
  left: number;
  width: number;
  right: number;
}

function clampGroupMenuPosition(
  clientX: number,
  clientY: number,
  menuWidth = GROUP_MENU_WIDTH,
  menuHeight = GROUP_MENU_HEIGHT,
): { left: number; top: number } {
  const width = Math.min(menuWidth, Math.max(0, window.innerWidth - GROUP_MENU_VIEWPORT_GAP * 2));
  const height = Math.min(menuHeight, Math.max(0, window.innerHeight - GROUP_MENU_VIEWPORT_GAP * 2));
  return {
    left: Math.max(
      GROUP_MENU_VIEWPORT_GAP,
      Math.min(clientX, window.innerWidth - width - GROUP_MENU_VIEWPORT_GAP),
    ),
    top: Math.max(
      GROUP_MENU_VIEWPORT_GAP,
      Math.min(clientY, window.innerHeight - height - GROUP_MENU_VIEWPORT_GAP),
    ),
  };
}

function fillRuleMatches(record: TableRecordDto, field: FieldDefinition, rule: ConditionalFillRule): boolean {
  const actual = record.data[field.id];
  const empty = actual === undefined || actual === null || actual === "" || (Array.isArray(actual) && actual.length === 0);
  if (rule.operator === "is_empty") return empty;
  if (rule.operator === "is_not_empty") return !empty;
  if (rule.operator === "is_true") return actual === true;
  if (rule.operator === "is_false") return actual !== true;
  if (rule.operator === "is" || rule.operator === "equals") return actual === rule.value;
  if (rule.operator === "is_not" || rule.operator === "not_equals") return actual !== rule.value;
  if (rule.operator === "contains" || rule.operator === "not_contains") {
    const contains = String(actual ?? "").toLocaleLowerCase("zh-CN").includes(String(rule.value ?? "").toLocaleLowerCase("zh-CN"));
    return rule.operator === "contains" ? contains : !contains;
  }
  if (rule.operator === "contains_any" || rule.operator === "contains_all" || rule.operator === "contains_none") {
    const values = Array.isArray(actual) ? actual : [];
    const expected = Array.isArray(rule.value) ? rule.value : [];
    if (rule.operator === "contains_any") return expected.some((value) => values.includes(value));
    if (rule.operator === "contains_all") return expected.every((value) => values.includes(value));
    return expected.every((value) => !values.includes(value));
  }
  const left = field.fieldType === "date" ? Date.parse(String(actual ?? "")) : Number(actual);
  const right = field.fieldType === "date" ? Date.parse(String(rule.value ?? "")) : Number(rule.value);
  if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
  if (rule.operator === "greater_than" || rule.operator === "after") return left > right;
  if (rule.operator === "greater_than_or_equal" || rule.operator === "on_or_after") return left >= right;
  if (rule.operator === "less_than" || rule.operator === "before") return left < right;
  if (rule.operator === "less_than_or_equal" || rule.operator === "on_or_before") return left <= right;
  return false;
}

interface VisibleGridRow {
  kind: "record" | "group";
  recordIndex?: number;
  level?: number;
  field?: FieldDefinition;
  label?: string;
  group?: GroupSummary;
}

function sameCell(left: GridCellId | null, right: GridCellId): boolean {
  return Boolean(
    left && left.rowId === right.rowId && left.columnId === right.columnId,
  );
}

interface DataColumnMeta {
  field: FieldDefinition;
  columnIndex: number;
}

interface GridInteractionContextValue {
  active: GridCellId | null;
  editing: GridEditingSession | null;
  busyCells: ReadonlySet<string>;
  readOnlyEmptyAttachments?: boolean;
  onOpenAttachment?: (record: TableRecordDto, field: FieldDefinition) => void;
  selectCell(cell: GridCellId, extend?: boolean): void;
  startCellEditing(cell: GridCellId, source: GridEditingSession["source"]): void;
  cancelEditing(): void;
  commitCell(record: TableRecordDto, field: FieldDefinition, value: JsonValue): Promise<void>;
  moveFromCell(cell: GridCellId, direction: -1 | 1): void;
  isCancelled(rowId: string, columnId: string): boolean;
  isInRange(cell: GridCellId): boolean;
  resolveEditCapability(record: TableRecordDto, field: FieldDefinition): EditCapability;
}

const GridInteractionContext = createContext<GridInteractionContextValue | null>(null);

function GridDataCell({ row, column }: CellContext<TableRecordDto, unknown>) {
  const interaction = useContext(GridInteractionContext);
  if (!interaction) throw new Error("GridDataCell must be rendered within DataGrid");
  const meta = column.columnDef.meta as DataColumnMeta | undefined;
  if (!meta) return null;
  const { field } = meta;
  const record = row.original;
  const cell = { rowId: record.id, columnId: field.id };
  const value = record.data[field.id];
  const capability = interaction.resolveEditCapability(record, field);
  const isEditing = sameCell(interaction.editing, cell);
  const Editor = isBasicEditableFieldType(field.fieldType)
    ? cellEditorRegistry[field.fieldType] ?? null
    : null;
  const writable = capability.editable && Editor !== null;
  const attachment = field.fieldType === "attachment" && interaction.onOpenAttachment;
  const key = `${record.id}:${field.id}`;
  return (
    <div
      className={[
        "grid-data-cell-inner",
        sameCell(interaction.active, cell) ? "active" : "",
        interaction.isInRange(cell) ? "selected-range" : "",
        writable ? "editable" : "readonly",
        attachment ? "attachment" : "",
        interaction.busyCells.has(key) ? "saving" : "",
      ].filter(Boolean).join(" ")}
      data-cell={`${row.index}:${meta.columnIndex}`}
      data-cell-id={`${record.id}:${field.id}`}
      data-editing={isEditing || undefined}
      onClick={(event) => {
        // Keep native editor clicks inside the active cell so they retain focus,
        // caret positioning, and text-selection behavior.
        if (isEditing) {
          event.stopPropagation();
          return;
        }
        interaction.selectCell(cell, event.shiftKey);
        if (attachment) {
          event.stopPropagation();
          interaction.onOpenAttachment?.(record, field);
          return;
        }
        if (field.fieldType === "checkbox" && writable && !interaction.busyCells.has(key)) {
          void interaction.commitCell(record, field, value !== true);
        }
      }}
      onDoubleClick={(event) => {
        event.stopPropagation();
        interaction.selectCell(cell);
        if (field.fieldType !== "checkbox") interaction.startCellEditing(cell, "mouse");
      }}
    >
      {isEditing && writable && Editor ? (
        <Editor
          field={field}
          value={value}
          relationDisplay={record.relationDisplay?.[field.id]}
          onCancel={interaction.cancelEditing}
          onCommit={(next: JsonValue) => {
            if (interaction.isCancelled?.(record.id, field.id)) return;
            void interaction.commitCell(record, field, next);
          }}
          onMove={(direction: -1 | 1) => interaction.moveFromCell(cell, direction)}
        />
      ) : (
        <span className="grid-cell-rendered-value">
          {renderCellValue(field, value, record.relationDisplay?.[field.id], record.formulaErrors?.[field.id], record.computedAccess?.[field.id], record.computedErrors?.[field.id], interaction.readOnlyEmptyAttachments)}
        </span>
      )}
    </div>
  );
}

export function DataGrid(props: DataGridProps) {
  const {
    fields,
    allFields = fields,
    records,
    total,
    permission,
    loading,
    loadingMore,
    searchActive,
    searchMatchIds,
    searchMatchCount,
    stateResetKey = "default",
    relationTargetAccess = {},
    viewConfig,
    groups = [],
    onViewConfigChange,
    onLoadMore,
    onOpenRecord,
    onOpenAttachment,
    onSelectionChange,
    onUpdateCell,
    onBatchWrite,
    onMutationError,
    resolveEditCapability: resolveEditCapabilityOverride,
  } = props;
  const viewportRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<GridCellId | null>(null);
  const [anchor, setAnchor] = useState<GridCellId | null>(null);
  const [extent, setExtent] = useState<GridCellId | null>(null);
  const [editing, setEditing] = useState<GridEditingSession | null>(null);
  const editingRef = useRef<GridEditingSession | null>(null);
  const cancelledEditingRef = useRef<string | null>(null);
  editingRef.current = editing;
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [busyCells, setBusyCells] = useState<Set<string>>(new Set());
  const [transientColumnWidths, setTransientColumnWidths] = useState<Record<string, number> | null>(null);
  const [resizingColumnId, setResizingColumnId] = useState<string | null>(null);
  const [expandedGroupKeys, setExpandedGroupKeys] = useState<Set<string>>(new Set());
  const expandedGroupKeysRef = useRef<Set<string>>(new Set());
  const [groupMenu, setGroupMenu] = useState<GroupMenuState | null>(null);
  const groupMenuRef = useRef<HTMLDivElement>(null);
  const [groupStatMenu, setGroupStatMenu] = useState<GroupStatMenuState | null>(null);
  const groupStatMenuRef = useRef<HTMLDivElement>(null);
  const resizeFrameRef = useRef<number | null>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const committedResizeRef = useRef<{ fieldId: string; width: number } | null>(null);
  const focusFrameRef = useRef<number | null>(null);
  const canEdit = permission === "edit" || permission === "manage" || permission === "admin";
  const resolveEditCapability = useCallback((record: TableRecordDto, field: FieldDefinition): EditCapability => {
    if (!canEdit) return { editable: false, reason: "NO_PERMISSION" };
    if (field.readonly) return { editable: false, reason: "READ_ONLY_FIELD" };
    if (field.fieldType === "relation" && relationTargetAccess[field.id] !== true) {
      return { editable: false, reason: "RELATION_ACCESS" };
    }
    if (!isBasicEditableFieldType(field.fieldType) || !cellEditorRegistry[field.fieldType]) {
      return { editable: false, reason: "NO_EDITOR" };
    }
    return resolveEditCapabilityOverride?.(record, field) ?? { editable: true };
  }, [canEdit, relationTargetAccess, resolveEditCapabilityOverride]);
  const layout = useMemo(
    () => viewConfig ? { ...DEFAULT_VIEW_CONFIG, ...viewConfig } : DEFAULT_VIEW_CONFIG,
    [viewConfig],
  );
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const columnWidths = transientColumnWidths ?? layout.columnWidths;
  const schemaKey = fields.map((field) => field.id).join(":");
  const groupDefinitionKey = groups.map((group) => `${group.fieldId}:${group.direction}`).join("|");
  const rowHeight = 38;
  const groupRowHeight = 32;
  const closeGroupMenu = useCallback(() => setGroupMenu(null), []);
  const closeGroupStatMenu = useCallback(() => setGroupStatMenu(null), []);

  useEffect(() => {
    setActive(null);
    setAnchor(null);
    setExtent(null);
    setEditing(null);
    cancelledEditingRef.current = null;
    setSelectedIds(new Set());
    const initialExpanded = new Set<string>(layoutRef.current.expandedGroupKeys ?? []);
    expandedGroupKeysRef.current = initialExpanded;
    setExpandedGroupKeys(initialExpanded);
    closeGroupMenu();
    closeGroupStatMenu();
  }, [closeGroupMenu, closeGroupStatMenu, groupDefinitionKey, schemaKey, stateResetKey]);

  useEffect(() => () => {
    if (focusFrameRef.current !== null) window.cancelAnimationFrame(focusFrameRef.current);
  }, []);

  useEffect(() => {
    onSelectionChange(records.filter((record) => selectedIds.has(record.id)));
  }, [onSelectionChange, records, selectedIds]);

  const selectCell = useCallback((cell: GridCellId, extend = false) => {
    setActive(cell);
    if (extend) {
      setAnchor((current) => current ?? cell);
      setExtent(cell);
    } else {
      setAnchor(cell);
      setExtent(cell);
    }
  }, []);

  const focusViewport = useCallback(() => {
    if (focusFrameRef.current !== null) window.cancelAnimationFrame(focusFrameRef.current);
    focusFrameRef.current = window.requestAnimationFrame(() => {
      focusFrameRef.current = null;
      viewportRef.current?.focus({ preventScroll: true });
    });
  }, []);

  const cancelEditing = useCallback(() => {
    const current = editingRef.current;
    if (current) cancelledEditingRef.current = `${current.rowId}:${current.columnId}`;
    setEditing(null);
    focusViewport();
  }, [focusViewport]);

  const startCellEditing = useCallback((cell: GridCellId, source: GridEditingSession["source"]) => {
    const record = records.find((candidate) => candidate.id === cell.rowId);
    const field = fields.find((candidate) => candidate.id === cell.columnId);
    if (!record || !field || !resolveEditCapability(record, field).editable) return;
    if (focusFrameRef.current !== null) {
      window.cancelAnimationFrame(focusFrameRef.current);
      focusFrameRef.current = null;
    }
    cancelledEditingRef.current = null;
    setEditing({ ...cell, source });
  }, [fields, records, resolveEditCapability]);

  useEffect(() => {
    if (!editing) return;
    const handleEscape = (event: globalThis.KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key !== "Escape" && event.key !== "Esc" && event.key !== "ESC") return;
      event.preventDefault();
      event.stopPropagation();
      cancelEditing();
    };
    window.addEventListener("keydown", handleEscape, true);
    return () => window.removeEventListener("keydown", handleEscape, true);
  }, [cancelEditing, editing]);

  const isInRange = useCallback(
    (cell: GridCellId): boolean => {
      if (!anchor || !extent) return false;
      const cellCoordinate = { rowIndex: records.findIndex((record) => record.id === cell.rowId), columnIndex: fields.findIndex((field) => field.id === cell.columnId) };
      const anchorCoordinate = { rowIndex: records.findIndex((record) => record.id === anchor.rowId), columnIndex: fields.findIndex((field) => field.id === anchor.columnId) };
      const extentCoordinate = { rowIndex: records.findIndex((record) => record.id === extent.rowId), columnIndex: fields.findIndex((field) => field.id === extent.columnId) };
      if (cellCoordinate.rowIndex < 0 || cellCoordinate.columnIndex < 0 || anchorCoordinate.rowIndex < 0 || extentCoordinate.rowIndex < 0) return false;
      return (
        cellCoordinate.rowIndex >= Math.min(anchorCoordinate.rowIndex, extentCoordinate.rowIndex) &&
        cellCoordinate.rowIndex <= Math.max(anchorCoordinate.rowIndex, extentCoordinate.rowIndex) &&
        cellCoordinate.columnIndex >= Math.min(anchorCoordinate.columnIndex, extentCoordinate.columnIndex) &&
        cellCoordinate.columnIndex <= Math.max(anchorCoordinate.columnIndex, extentCoordinate.columnIndex)
      );
    },
    [anchor, extent, fields, records],
  );

  const commitCell = useCallback(
    async (record: TableRecordDto, field: FieldDefinition, value: JsonValue): Promise<void> => {
      const key = `${record.id}:${field.id}`;
      if (busyCells.has(key)) return;
      setBusyCells((current) => new Set(current).add(key));
      setEditing(null);
      focusViewport();
      try {
        await onUpdateCell(record, field, value);
      } catch (error: unknown) {
        onMutationError(error, record.id, "cell");
      } finally {
        setBusyCells((current) => {
          const next = new Set(current);
          next.delete(key);
          return next;
        });
      }
    },
    [busyCells, focusViewport, onMutationError, onUpdateCell],
  );

  const groupLocalRowNumbers = useMemo(() => {
    const result = new Map<string, number>();
    if (groups.length === 0) return result;
    const groupField = allFields.find((candidate) => candidate.id === groups[0]?.fieldId);
    if (!groupField) return result;
    const counters = new Map<string, number>();
    records.forEach((record) => {
      const key = `${groupField.id}:${JSON.stringify(record.data[groupField.id] ?? null)}`;
      const next = (counters.get(key) ?? 0) + 1;
      counters.set(key, next);
      result.set(record.id, next);
    });
    return result;
  }, [allFields, groups, records]);

  const dataColumns = useMemo<ColumnDef<TableRecordDto>[]>(
    () =>
      fields.map((field, columnIndex) => ({
        id: field.id,
        meta: { field, columnIndex } satisfies DataColumnMeta,
        size: fieldWidth(field, columnWidths),
        header: () => (
          <span className="grid-field-header">
            <span className="grid-field-type-icon" aria-hidden="true">{fieldTypeIcon(field)}</span>
            <span className="grid-field-name">{field.name}</span>
            {field.isPrimary ? <Tooltip title="主字段"><span className="grid-primary-mark"><PushpinOutlined /><span className="sr-only">主字段</span></span></Tooltip> : null}
            {field.readonly ? <Tooltip title="此字段为只读"><span className="grid-readonly-mark"><LockOutlined /><span className="sr-only">只读</span></span></Tooltip> : null}
          </span>
        ),
        cell: GridDataCell,
      })),
    [columnWidths, fields],
  );

  const columns = useMemo<ColumnDef<TableRecordDto>[]>(
    () => [
      {
        id: "rowGutter",
        size: ROW_GUTTER_WIDTH,
        header: () => (
          <Checkbox
            aria-label="选择当前已加载记录"
            checked={records.length > 0 && records.every((record) => selectedIds.has(record.id))}
            indeterminate={selectedIds.size > 0 && !records.every((record) => selectedIds.has(record.id))}
            onChange={(event) =>
              setSelectedIds(event.target.checked ? new Set(records.map((record) => record.id)) : new Set())
            }
          />
        ),
        cell: ({ row }) => (
          <div className="grid-row-gutter">
            <button
              className="grid-row-number"
              type="button"
              aria-label={`打开第 ${groupLocalRowNumbers.get(row.original.id) ?? row.index + 1} 条记录`}
              onClick={() => onOpenRecord(row.original)}
            >
              {groupLocalRowNumbers.get(row.original.id) ?? row.index + 1}
            </button>
            <Checkbox
              className="grid-row-selection"
              aria-label={`选择第 ${row.index + 1} 条记录`}
              checked={selectedIds.has(row.original.id)}
              onChange={(event) =>
                setSelectedIds((current) => {
                  const next = new Set(current);
                  if (event.target.checked) next.add(row.original.id);
                  else next.delete(row.original.id);
                  return next;
                })
              }
            />
          </div>
        ),
      },
      ...dataColumns,
    ],
    [dataColumns, groupLocalRowNumbers, onOpenRecord, records, selectedIds],
  );

  const table = useReactTable({ data: records, columns, getCoreRowModel: getCoreRowModel() });
  const rows = table.getRowModel().rows;
  const groupSummaries = useMemo<GroupSummary[]>(() => {
    if (groups.length === 0) return [];
    const groupField = allFields.find((candidate) => candidate.id === groups[0]?.fieldId);
    if (!groupField) return [];
    const byKey = new Map<string, GroupSummary>();
    const numericFields = fields.filter((field) => field.fieldType === "currency" || field.fieldType === "number");
    records.forEach((record, recordIndex) => {
      const rawKey = JSON.stringify(record.data[groupField.id] ?? null);
      const label = serializeCellValue(groupField, record.data[groupField.id], record.relationDisplay?.[groupField.id]) || "（空）";
      const key = `${groupField.id}:${rawKey}`;
      const summary = byKey.get(key) ?? {
        key,
        field: groupField,
        label,
        recordIndices: [],
        sums: numericFields.map((field) => ({
          fieldId: field.id,
          fieldName: field.name,
          value: 0,
          aggregation: layout.groupAggregations[field.id] ?? "none",
        })),
      };
      summary.recordIndices.push(recordIndex);
      for (const sum of summary.sums) {
        const field = numericFields.find((candidate) => candidate.id === sum.fieldId)!;
        const value = Number(record.data[field.id] ?? 0);
        if (Number.isFinite(value)) sum.value += value;
      }
      byKey.set(key, summary);
    });
    return [...byKey.values()];
  }, [allFields, fields, groups, layout.groupAggregations, records]);
  const rowFillColors = useMemo(() => {
    const byId = new Map<string, string>();
    for (const record of records) {
      const matched = layout.fillRules.find((rule) => {
        const field = allFields.find((candidate) => candidate.id === rule.fieldId);
        return field ? fillRuleMatches(record, field, rule) : false;
      });
      if (matched) byId.set(record.id, matched.color);
    }
    return byId;
  }, [allFields, layout.fillRules, records]);
  const visibleRows = useMemo<VisibleGridRow[]>(() => {
    if (groups.length === 0) return records.map((_, recordIndex) => ({ kind: "record", recordIndex }));
    return groupSummaries.flatMap((group) => [
      { kind: "group" as const, level: 0, field: group.field, label: group.label, group },
      ...(expandedGroupKeys.has(group.key)
        ? group.recordIndices.map((recordIndex) => ({ kind: "record" as const, recordIndex }))
        : []),
    ]);
  }, [expandedGroupKeys, groupSummaries, groups.length, records]);
  const visibleRecordIndices = useMemo(
    () => visibleRows.flatMap((row) => row.kind === "record" && row.recordIndex !== undefined ? [row.recordIndex] : []),
    [visibleRows],
  );
  const virtualizer = useVirtualizer({
    count: visibleRows.length,
    getScrollElement: () => viewportRef.current,
    estimateSize: (index) => visibleRows[index]?.kind === "group" ? groupRowHeight + GROUP_ROW_GAP : rowHeight,
    getItemKey: (index) => {
      const item = visibleRows[index];
      if (item?.kind === "record") return records[item.recordIndex!]?.id ?? `record-${index}`;
      return `group-${item?.level ?? 0}-${item?.field?.id ?? "unknown"}-${item?.label ?? index}`;
    },
    overscan: OVERSCAN,
    useFlushSync: false,
  });
  const virtualizerRef = useRef(virtualizer);
  virtualizerRef.current = virtualizer;
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => virtualizerRef.current.measure());
    return () => window.cancelAnimationFrame(frame);
  }, [rowHeight, groupRowHeight]);
  useEffect(() => {
    // Column resizing changes the horizontal metrics used by virtualized rows.
    // Re-measure after each committed/transient width update so cached layout
    // data cannot keep the old grid geometry.
    const frame = window.requestAnimationFrame(() => virtualizerRef.current.measure());
    return () => window.cancelAnimationFrame(frame);
  }, [columnWidths]);
  const totalWidth = table.getTotalSize();
  const groupColumnLayouts = useMemo(() => {
    const layouts = new Map<string, GroupColumnLayout>();
    let left = ROW_GUTTER_WIDTH;
    for (const field of fields) {
      const width = fieldWidth(field, columnWidths);
      layouts.set(field.id, { left, width, right: left + width });
      left += width;
    }
    return layouts;
  }, [columnWidths, fields]);
  const groupHeadingField = fields.find((field) => field.isPrimary) ?? fields[0];
  const frozenPositions = useMemo(() => {
    const positions = new Map<string, number>();
    let left = ROW_GUTTER_WIDTH;
    for (const field of fields) {
      if (!layout.frozenFieldIds.includes(field.id)) break;
      positions.set(field.id, left);
      left += fieldWidth(field, columnWidths);
    }
    return positions;
  }, [columnWidths, fields, layout.frozenFieldIds]);
  const frozenWidth = useMemo(() => {
    let width = ROW_GUTTER_WIDTH;
    for (const field of fields) {
      if (!layout.frozenFieldIds.includes(field.id)) break;
      width += fieldWidth(field, columnWidths);
    }
    return width;
  }, [columnWidths, fields, layout.frozenFieldIds]);

  useEffect(() => {
    const committed = committedResizeRef.current;
    if (!committed) return;
    const externalWidth = layout.columnWidths[committed.fieldId];
    if (externalWidth === committed.width) {
      committedResizeRef.current = null;
      setTransientColumnWidths(null);
    }
  }, [layout.columnWidths]);

  useEffect(() => () => {
    resizeCleanupRef.current?.();
    if (resizeFrameRef.current !== null) window.cancelAnimationFrame(resizeFrameRef.current);
  }, []);

  useEffect(() => {
    if (!groupMenu) return;
    const handlePointerDown = (event: PointerEvent): void => {
      const target = event.target as Node | null;
      if (target && groupMenuRef.current?.contains(target)) return;
      closeGroupMenu();
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      closeGroupMenu();
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("scroll", closeGroupMenu, true);
    window.addEventListener("resize", closeGroupMenu);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("scroll", closeGroupMenu, true);
      window.removeEventListener("resize", closeGroupMenu);
    };
  }, [closeGroupMenu, groupMenu]);

  useLayoutEffect(() => {
    if (!groupMenu || !groupMenuRef.current) return;
    const bounds = groupMenuRef.current.getBoundingClientRect();
    const next = clampGroupMenuPosition(
      groupMenu.anchorX,
      groupMenu.anchorY,
      bounds.width || GROUP_MENU_WIDTH,
      bounds.height || GROUP_MENU_HEIGHT,
    );
    if (next.left !== groupMenu.left || next.top !== groupMenu.top) {
      setGroupMenu((current) => current ? { ...current, ...next } : current);
    }
    groupMenuRef.current.focus({ preventScroll: true });
  }, [groupMenu]);

  useEffect(() => {
    if (!groupStatMenu) return;
    const handlePointerDown = (event: PointerEvent): void => {
      const target = event.target as Node | null;
      if (target && groupStatMenuRef.current?.contains(target)) return;
      closeGroupStatMenu();
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      closeGroupStatMenu();
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("scroll", closeGroupStatMenu, true);
    window.addEventListener("resize", closeGroupStatMenu);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("scroll", closeGroupStatMenu, true);
      window.removeEventListener("resize", closeGroupStatMenu);
    };
  }, [closeGroupStatMenu, groupStatMenu]);

  useLayoutEffect(() => {
    if (!groupStatMenu || !groupStatMenuRef.current) return;
    const bounds = groupStatMenuRef.current.getBoundingClientRect();
    const next = clampGroupMenuPosition(
      groupStatMenu.anchorX,
      groupStatMenu.anchorY,
      bounds.width || GROUP_STAT_MENU_WIDTH,
      bounds.height || GROUP_STAT_MENU_HEIGHT,
    );
    if (next.left !== groupStatMenu.left || next.top !== groupStatMenu.top) {
      setGroupStatMenu((current) => current ? { ...current, ...next } : current);
    }
    groupStatMenuRef.current.focus({ preventScroll: true });
  }, [groupStatMenu]);

  const setExpandedGroups = useCallback((next: Set<string>): void => {
    expandedGroupKeysRef.current = next;
    setExpandedGroupKeys(next);
    onViewConfigChange?.({ ...layout, expandedGroupKeys: [...next] });
  }, [layout, onViewConfigChange]);

  const setGroupExpanded = useCallback((groupKey: string, expanded: boolean): void => {
    const next = new Set(expandedGroupKeysRef.current);
    if (next.has(groupKey) === expanded) return;
    if (expanded) next.add(groupKey);
    else next.delete(groupKey);
    setExpandedGroups(next);
  }, [setExpandedGroups]);

  const openGroupMenu = (event: MouseEvent<HTMLDivElement>, groupKey: string): void => {
    event.preventDefault();
    event.stopPropagation();
    setGroupMenu({
      groupKey,
      anchorX: event.clientX,
      anchorY: event.clientY,
      ...clampGroupMenuPosition(event.clientX, event.clientY),
    });
  };

  const openGroupStatMenu = (
    event: MouseEvent<HTMLButtonElement>,
    groupKey: string,
    kind: GroupStatMenuState["kind"],
    fieldId?: string,
  ): void => {
    event.preventDefault();
    event.stopPropagation();
    closeGroupMenu();
    setGroupStatMenu({
      groupKey,
      kind,
      fieldId,
      anchorX: event.clientX,
      anchorY: event.clientY,
      ...clampGroupMenuPosition(event.clientX, event.clientY, GROUP_STAT_MENU_WIDTH, GROUP_STAT_MENU_HEIGHT),
    });
  };

  const stickyStyle = (columnId: string, header = false): CSSProperties => {
    const common = header ? { zIndex: 5 } : { zIndex: 3 };
    if (columnId === "rowGutter") return { ...common, left: 0, position: "sticky" };
    const left = frozenPositions.get(columnId);
    return left === undefined ? {} : { ...common, left, position: "sticky" };
  };

  const beginResize = (event: MouseEvent<HTMLSpanElement>, field: FieldDefinition): void => {
    if (!onViewConfigChange) return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startWidth = fieldWidth(field, columnWidths);
    const baseWidths = { ...columnWidths };
    let pendingWidth = startWidth;
    resizeCleanupRef.current?.();
    setResizingColumnId(field.id);
    const move = (moveEvent: globalThis.MouseEvent): void => {
      pendingWidth = clampColumnWidth(startWidth + moveEvent.clientX - startX, startWidth);
      if (resizeFrameRef.current !== null) return;
      resizeFrameRef.current = window.requestAnimationFrame(() => {
        resizeFrameRef.current = null;
        setTransientColumnWidths({ ...baseWidths, [field.id]: pendingWidth });
      });
    };
    const cleanup = (): void => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      window.removeEventListener("blur", blur);
      resizeCleanupRef.current = null;
    };
    const finish = (clientX?: number): void => {
      if (clientX !== undefined) {
        pendingWidth = clampColumnWidth(startWidth + clientX - startX, startWidth);
      }
      cleanup();
      if (resizeFrameRef.current !== null) {
        window.cancelAnimationFrame(resizeFrameRef.current);
        resizeFrameRef.current = null;
      }
      setResizingColumnId(null);
      if (pendingWidth === startWidth) {
        setTransientColumnWidths(null);
        return;
      }
      setTransientColumnWidths({ ...baseWidths, [field.id]: pendingWidth });
      committedResizeRef.current = { fieldId: field.id, width: pendingWidth };
      onViewConfigChange({
        ...(viewConfig ?? DEFAULT_VIEW_CONFIG),
        columnWidths: { ...baseWidths, [field.id]: pendingWidth },
      });
    };
    const up = (upEvent: globalThis.MouseEvent): void => finish(upEvent.clientX);
    const blur = (): void => finish();
    resizeCleanupRef.current = cleanup;
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up, { once: true });
    window.addEventListener("blur", blur, { once: true });
  };

  const fitColumnWidth = (event: MouseEvent<HTMLSpanElement>, field: FieldDefinition): void => {
    if (!onViewConfigChange) return;
    event.preventDefault();
    event.stopPropagation();
    resizeCleanupRef.current?.();
    if (resizeFrameRef.current !== null) {
      window.cancelAnimationFrame(resizeFrameRef.current);
      resizeFrameRef.current = null;
    }
    setResizingColumnId(null);

    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    const headerStyle = window.getComputedStyle(event.currentTarget.parentElement!);
    const bodyStyle = window.getComputedStyle(viewportRef.current?.querySelector(".grid-data-cell-inner") ?? event.currentTarget.parentElement!);
    const relationStyle = window.getComputedStyle(viewportRef.current?.querySelector(".grid-relation-chip") ?? event.currentTarget.parentElement!);
    const measure = (text: string, style: CSSStyleDeclaration): number => {
      if (!context) return estimatedTextWidth(text);
      context.font = `${style.fontWeight || "400"} ${style.fontSize || "13px"} ${style.fontFamily || "sans-serif"}`;
      return context.measureText(text).width;
    };
    const headerChrome = 39 + (field.isPrimary ? 20 : 0) + (field.readonly ? 20 : 0);
    let widest = measure(field.name, headerStyle) + headerChrome;
    const viewport = viewportRef.current;
    const scrollTop = viewport?.scrollTop ?? 0;
    const viewportHeight = viewport?.clientHeight ?? 0;
    for (const virtualRow of virtualizer.getVirtualItems()) {
      if (viewportHeight > 0 && (virtualRow.start + virtualRow.size <= scrollTop || virtualRow.start >= scrollTop + viewportHeight)) continue;
      const item = visibleRows[virtualRow.index];
      if (item?.kind === "record") {
        const record = records[item.recordIndex!];
        if (!record) continue;
        const value = record.data[field.id];
        const display = renderedText(renderCellValue(
          field, value, record.relationDisplay?.[field.id], record.formulaErrors?.[field.id],
          record.computedAccess?.[field.id], record.computedErrors?.[field.id],
        ));
        const chipCount = field.fieldType === "relation"
          ? Math.min(record.relationDisplay?.[field.id]?.values.length ?? 0, 3)
          : field.fieldType === "multi_select" || (Array.isArray(value) && ["lookup", "rollup"].includes(field.fieldType))
            ? Math.min(Array.isArray(value) ? value.length : 0, 3)
            : field.fieldType === "single_select" ? 1 : 0;
        const chrome = 19 + chipCount * 16 + (chipCount > 1 ? (chipCount - 1) * 4 : 0)
          + (field.name === "参编状态" ? 16 : 0)
          + (field.fieldType === "attachment" ? 20 : 0);
        widest = Math.max(widest, measure(display, field.fieldType === "relation" ? relationStyle : bodyStyle) + chrome);
      } else if (item?.kind === "group") {
        const group = item.group!;
        if (group.field.id === field.id) {
          widest = Math.max(widest, measure(group.label, bodyStyle) + 38);
        }
        const sum = group.sums.find((entry) => entry.fieldId === field.id);
        if (sum?.aggregation === "sum") {
          widest = Math.max(widest, measure(renderedText(renderCellValue(field, sum.value)), bodyStyle) + 38);
        }
      }
    }
    const width = clampColumnWidth(Math.ceil(widest + 2), defaultFieldWidth(field));
    setTransientColumnWidths({ ...columnWidths, [field.id]: width });
    committedResizeRef.current = { fieldId: field.id, width };
    onViewConfigChange({
      ...(viewConfig ?? DEFAULT_VIEW_CONFIG),
      columnWidths: { ...columnWidths, [field.id]: width },
    });
  };

  const moveActive = useCallback(
    (rowDelta: number, columnDelta: number, extend: boolean): void => {
      if (visibleRecordIndices.length === 0 || fields.length === 0) return;
      const current = active
        ? { rowIndex: records.findIndex((record) => record.id === active.rowId), columnIndex: fields.findIndex((field) => field.id === active.columnId) }
        : { rowIndex: visibleRecordIndices[0]!, columnIndex: 0 };
      if (current.rowIndex < 0 || current.columnIndex < 0) return;
      const currentVisiblePosition = Math.max(0, visibleRecordIndices.indexOf(current.rowIndex));
      const nextVisiblePosition = Math.max(
        0,
        Math.min(visibleRecordIndices.length - 1, currentVisiblePosition + rowDelta),
      );
      const next = {
        rowIndex: visibleRecordIndices[nextVisiblePosition]!,
        columnIndex: Math.max(0, Math.min(fields.length - 1, current.columnIndex + columnDelta)),
      };
      const nextRecord = records[next.rowIndex];
      const nextField = fields[next.columnIndex];
      if (!nextRecord || !nextField) return;
      selectCell({ rowId: nextRecord.id, columnId: nextField.id }, extend);
      const virtualRowIndex = visibleRows.findIndex(
        (row) => row.kind === "record" && row.recordIndex === next.rowIndex,
      );
      if (virtualRowIndex >= 0) virtualizer.scrollToIndex(virtualRowIndex, { align: "auto" });
      window.requestAnimationFrame(() => {
        viewportRef.current
          ?.querySelector<HTMLElement>(`[data-cell="${next.rowIndex}:${next.columnIndex}"]`)
          ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      });
    },
    [active, fields, records, selectCell, virtualizer, visibleRecordIndices, visibleRows],
  );

  const moveFromCell = useCallback((cell: GridCellId, direction: -1 | 1): void => {
    const columnIndex = fields.findIndex((field) => field.id === cell.columnId);
    const rowIndex = records.findIndex((record) => record.id === cell.rowId);
    if (columnIndex < 0 || rowIndex < 0) return;
    const nextColumn = Math.max(0, Math.min(fields.length - 1, columnIndex + direction));
    const nextField = fields[nextColumn];
    const record = records[rowIndex];
    if (!nextField || !record) return;
    selectCell({ rowId: record.id, columnId: nextField.id });
    focusViewport();
  }, [fields, focusViewport, records, selectCell]);

  const activeCoordinate = useMemo<GridCellCoordinate | null>(() => {
    if (!active) return null;
    const rowIndex = records.findIndex((record) => record.id === active.rowId);
    const columnIndex = fields.findIndex((field) => field.id === active.columnId);
    return rowIndex >= 0 && columnIndex >= 0 ? { rowIndex, columnIndex } : null;
  }, [active, fields, records]);
  const anchorCoordinate = useMemo<GridCellCoordinate | null>(() => {
    if (!anchor) return null;
    const rowIndex = records.findIndex((record) => record.id === anchor.rowId);
    const columnIndex = fields.findIndex((field) => field.id === anchor.columnId);
    return rowIndex >= 0 && columnIndex >= 0 ? { rowIndex, columnIndex } : null;
  }, [anchor, fields, records]);
  const extentCoordinate = useMemo<GridCellCoordinate | null>(() => {
    if (!extent) return null;
    const rowIndex = records.findIndex((record) => record.id === extent.rowId);
    const columnIndex = fields.findIndex((field) => field.id === extent.columnId);
    return rowIndex >= 0 && columnIndex >= 0 ? { rowIndex, columnIndex } : null;
  }, [extent, fields, records]);

  const selectedMatrix = useCallback((): string[][] => {
    if (!active) return [];
    if (!activeCoordinate) return [];
    const startRow = Math.min(anchorCoordinate?.rowIndex ?? activeCoordinate.rowIndex, extentCoordinate?.rowIndex ?? activeCoordinate.rowIndex);
    const endRow = Math.max(anchorCoordinate?.rowIndex ?? activeCoordinate.rowIndex, extentCoordinate?.rowIndex ?? activeCoordinate.rowIndex);
    const startColumn = Math.min(
      anchorCoordinate?.columnIndex ?? activeCoordinate.columnIndex,
      extentCoordinate?.columnIndex ?? activeCoordinate.columnIndex,
    );
    const endColumn = Math.max(
      anchorCoordinate?.columnIndex ?? activeCoordinate.columnIndex,
      extentCoordinate?.columnIndex ?? activeCoordinate.columnIndex,
    );
    return records.slice(startRow, endRow + 1).map((record) =>
      fields
        .slice(startColumn, endColumn + 1)
        .map((field) => serializeCellValue(
          field,
          record.data[field.id],
          record.relationDisplay?.[field.id],
          record.formulaErrors?.[field.id],
          record.computedAccess?.[field.id],
          record.computedErrors?.[field.id],
        )),
    );
  }, [active, activeCoordinate, anchorCoordinate, extentCoordinate, fields, records]);

  const copySelection = useCallback(async (): Promise<void> => {
    const matrix = selectedMatrix();
    if (matrix.length === 0) return;
    await navigator.clipboard.writeText(serializeClipboardMatrix(matrix));
  }, [selectedMatrix]);

  const pasteMatrix = useCallback(
    async (matrix: string[][]): Promise<void> => {
      if (!active || !activeCoordinate || matrix.length === 0) return;
      const width = Math.max(...matrix.map((row) => row.length));
      if (activeCoordinate.columnIndex + width > fields.length) {
        onMutationError(new ClipboardValueError("粘贴区域超出数据表字段范围"), undefined, "paste");
        return;
      }
      const lastTargetRow = activeCoordinate.rowIndex + matrix.length - 1;
      if (lastTargetRow >= records.length && records.length < total) {
        onMutationError(new ClipboardValueError("请先滚动加载目标记录后再粘贴"), undefined, "paste");
        return;
      }
      if (searchActive && lastTargetRow >= total) {
        onMutationError(
          new ClipboardValueError("搜索状态下不能通过粘贴追加新记录，请清除搜索后重试"),
          undefined,
          "paste",
        );
        return;
      }

      const updates: BatchWriteRecordUpdate[] = [];
      const creates: BatchWriteRecordCreate[] = [];
      let parsingRow = 0;
      let parsingColumn = 0;
      try {
        for (const [rowOffset, row] of matrix.entries()) {
          parsingRow = rowOffset;
          const targetIndex = activeCoordinate.rowIndex + rowOffset;
          const data: Record<string, JsonValue> = Object.create(null) as Record<string, JsonValue>;
          for (const [columnOffset, cell] of row.entries()) {
            parsingColumn = columnOffset;
            const field = fields[activeCoordinate.columnIndex + columnOffset]!;
            if (field.fieldType === "formula") {
              throw new ClipboardValueError("公式字段为只读字段");
            }
            if (field.fieldType === "lookup" || field.fieldType === "rollup") {
              throw new ClipboardValueError("计算字段为只读字段");
            }
            if (field.fieldType === "relation") {
              if (relationTargetAccess[field.id] !== true) {
                throw new ClipboardValueError("无权访问关联目标数据表");
              }
              data[field.id] = await parseRelationClipboardCellForField(
                field,
                cell,
                async (search) => (await fieldsApi.relationOptions(
                  field.id,
                  { search, limit: 100, offset: 0 },
                )).items,
              );
            } else {
              data[field.id] = parseClipboardCellForField(field, cell);
            }
          }
          const existing = records[targetIndex];
          if (existing) {
            updates.push({ id: existing.id, version: existing.version, data });
          } else {
            creates.push({
              clientId: globalThis.crypto?.randomUUID?.() ?? `paste-${Date.now()}-${rowOffset}`,
              data,
            });
          }
        }
      } catch (error: unknown) {
        const field = fields[activeCoordinate.columnIndex + parsingColumn];
        const message = error instanceof Error ? error.message : "粘贴数据不合法";
        onMutationError(
          new ClipboardValueError(`第 ${parsingRow + 1} 行 / “${field?.name ?? "字段"}”：${message}`),
          undefined,
          "paste",
        );
        return;
      }

      try {
        await onBatchWrite({
          ...(updates.length > 0 ? { updates } : {}),
          ...(creates.length > 0 ? { creates } : {}),
        });
        const lastRecord = records[activeCoordinate.rowIndex + matrix.length - 1];
        const lastField = fields[activeCoordinate.columnIndex + width - 1];
        if (!lastRecord || !lastField) return;
        setAnchor(active);
        setExtent({
          rowId: lastRecord.id,
          columnId: lastField.id,
        });
      } catch (error: unknown) {
        onMutationError(error, undefined, "paste");
      }
    },
    [active, activeCoordinate, fields, onBatchWrite, onMutationError, records, relationTargetAccess, searchActive, total],
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (editing) return;
    const field = activeCoordinate ? fields[activeCoordinate.columnIndex] : undefined;
    const record = activeCoordinate ? records[activeCoordinate.rowIndex] : undefined;
    if (event.key.startsWith("Arrow")) {
      event.preventDefault();
      moveActive(
        event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0,
        event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0,
        event.shiftKey,
      );
    } else if (event.key === "Enter" && active && field && record) {
      event.preventDefault();
      if (field.fieldType === "attachment" && onOpenAttachment) {
        onOpenAttachment(record, field);
      } else if (active && resolveEditCapability(record, field).editable) {
        startCellEditing(active, "keyboard");
      }
    } else if (event.key === "Tab") {
      event.preventDefault();
      moveActive(0, event.shiftKey ? -1 : 1, false);
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLocaleLowerCase() === "c") {
      event.preventDefault();
      void copySelection().catch((error: unknown) => onMutationError(error));
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLocaleLowerCase() === "v") {
      event.preventDefault();
      void navigator.clipboard
        .readText()
        .then((text) => pasteMatrix(parseClipboardMatrix(text)))
        .catch((error: unknown) => onMutationError(error, undefined, "paste"));
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>): void => {
    if (editing) return;
    event.preventDefault();
    void pasteMatrix(parseClipboardMatrix(event.clipboardData.getData("text/plain")));
  };

  const handleCopy = (event: ClipboardEvent<HTMLDivElement>): void => {
    if (editing) return;
    const matrix = selectedMatrix();
    if (matrix.length === 0) return;
    event.preventDefault();
    event.clipboardData.setData("text/plain", serializeClipboardMatrix(matrix));
  };

  const interactionValue = useMemo<GridInteractionContextValue>(() => ({
    active,
    editing,
    busyCells,
    readOnlyEmptyAttachments: props.readOnlyEmptyAttachments,
    onOpenAttachment,
    selectCell: (cell, extend = false) => {
      selectCell(cell, extend);
      focusViewport();
    },
    startCellEditing,
    cancelEditing,
    commitCell,
    moveFromCell,
    isCancelled: (rowId, columnId) => cancelledEditingRef.current === `${rowId}:${columnId}`,
    isInRange,
    resolveEditCapability,
  }), [active, busyCells, cancelEditing, commitCell, editing, focusViewport, isInRange, moveFromCell, onOpenAttachment, props.readOnlyEmptyAttachments, resolveEditCapability, selectCell, startCellEditing]);

  const menuGroup = groupMenu
    ? groupSummaries.find((group) => group.key === groupMenu.groupKey) ?? null
    : null;
  const menuGroupExpanded = menuGroup ? expandedGroupKeys.has(menuGroup.key) : false;
  const statMenuGroup = groupStatMenu
    ? groupSummaries.find((group) => group.key === groupStatMenu.groupKey) ?? null
    : null;
  const statMenuSum = groupStatMenu?.kind === "aggregation" && groupStatMenu.fieldId
    ? statMenuGroup?.sums.find((sum) => sum.fieldId === groupStatMenu.fieldId) ?? null
    : null;
  const aggregateSortKey: AggregateSortKey | null = statMenuSum?.fieldName === "合同金额" || statMenuSum?.fieldName === "已支付金额" || statMenuSum?.fieldName === "累计到账金额"
    ? statMenuSum.fieldName === "合同金额" ? "contract_amount_sum" : "received_amount_sum"
    : groupStatMenu?.kind === "recordCount" ? "record_count" : null;

  if (loading) {
    return (
      <div className="data-grid-loading" aria-label="正在加载记录">
        {Array.from({ length: 9 }, (_, index) => <Skeleton.Input key={index} active block />)}
      </div>
    );
  }
  if (records.length === 0) {
    return <div className="data-grid-empty"><Empty description={searchActive ? "没有匹配记录" : "暂无记录"} /></div>;
  }

  return (
    <EditorInteractionBoundary editing={editing !== null} rootRef={viewportRef} onOutside={cancelEditing}>
    <GridInteractionContext.Provider value={interactionValue}>
    <>
    <div className={`data-grid-frame${resizingColumnId ? " column-resizing" : ""}`} data-resizing-column={resizingColumnId ?? undefined}>
      <div
        ref={viewportRef}
        className="data-grid-viewport"
        style={{ "--data-grid-frozen-width": `${frozenWidth}px` } as CSSProperties}
        role="grid"
        aria-label="数据记录表格"
        aria-rowcount={total}
        tabIndex={0}
        onCopy={handleCopy}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        onScroll={(event) => {
          closeGroupMenu();
          const target = event.currentTarget;
          if (target.scrollHeight - target.scrollTop - target.clientHeight < 600) onLoadMore();
        }}
      >
        <div className="data-grid-table" style={{ width: totalWidth }}>
        {table.getHeaderGroups().map((headerGroup) => (
          <div className="data-grid-header" role="row" key={headerGroup.id}>
            {headerGroup.headers.map((header) => (
              <div
                className={`data-grid-header-cell${frozenPositions.has(header.column.id) || header.column.id === "rowGutter" ? " sticky" : ""}`}
                role="columnheader"
                key={header.id}
                style={{ width: header.getSize(), ...stickyStyle(header.column.id, true) }}
              >
                {header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}
                {fields.find((field) => field.id === header.column.id) ? (
                  <span
                    aria-label={`调整${fields.find((field) => field.id === header.column.id)!.name}列宽`}
                    className="grid-column-resize-handle"
                    onMouseDown={(event) => beginResize(event, fields.find((field) => field.id === header.column.id)!)}
                    onDoubleClick={(event) => fitColumnWidth(event, fields.find((field) => field.id === header.column.id)!)}
                    title="双击按当前可见内容调整列宽"
                  />
                ) : null}
              </div>
            ))}
          </div>
        ))}
        <div className="data-grid-body" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((virtualRow) => {
            const item = visibleRows[virtualRow.index]!;
            if (item.kind === "group") {
              const group = item.group!;
              const expanded = expandedGroupKeys.has(group.key);
              const headingLayout = (groupHeadingField ? groupColumnLayouts.get(groupHeadingField.id) : undefined)
                ?? { left: ROW_GUTTER_WIDTH, width: Math.max(0, totalWidth - ROW_GUTTER_WIDTH), right: totalWidth };
              const summaryLayouts = group.sums.flatMap((sum) => {
                const fieldLayout = groupColumnLayouts.get(sum.fieldId);
                const field = fields.find((candidate) => candidate.id === sum.fieldId);
                return fieldLayout && field ? [{ ...sum, field, left: fieldLayout.left, width: fieldLayout.width }] : [];
              });
              return (
                <div
                  className="data-grid-group-row"
                  data-group-header={`${item.level}:${item.field?.id}:${item.label}`}
                  key={`group-${virtualRow.index}`}
                  onContextMenu={(event) => openGroupMenu(event, group.key)}
                  role="row"
                  style={{ height: groupRowHeight, transform: `translateY(${virtualRow.start}px)`, width: totalWidth }}
                >
                  <div className="data-grid-group-column-lines" aria-hidden="true">
                    {table.getAllLeafColumns().map((column) => (
                      <span
                        className="data-grid-group-column-line"
                        data-group-column={column.id}
                        key={column.id}
                        style={{ width: column.getSize() }}
                      />
                    ))}
                  </div>
                  <div
                    className="data-grid-group-gutter"
                    style={{ width: ROW_GUTTER_WIDTH, position: "sticky", left: 0, zIndex: 3 }}
                  >
                    <button
                      className="data-grid-group-toggle"
                      type="button"
                      aria-expanded={expanded}
                      aria-haspopup="menu"
                      aria-label={`${expanded ? "收起" : "展开"}分组 ${group.label}`}
                      onClick={() => setGroupExpanded(group.key, !expanded)}
                    >
                      <span className="data-grid-group-chevron" aria-hidden="true">
                        {expanded ? <DownOutlined /> : <RightOutlined />}
                      </span>
                    </button>
                  </div>
                  <div
                    className="data-grid-group-heading"
                    data-group-heading-field={groupHeadingField?.id}
                    style={{ left: headingLayout.left, width: headingLayout.width }}
                  >
                    <div className="grid-data-cell-inner data-grid-group-title">
                      <Tooltip title={group.label} mouseEnterDelay={0.6}>
                        <strong
                          className="data-grid-group-name"
                          style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "clip" }}
                        >
                          {group.label}
                        </strong>
                      </Tooltip>
                    </div>
                    <button
                      className={`data-grid-group-stat-trigger data-grid-group-record-stat${layout.showGroupRecordCount ? "" : " is-hidden"}`}
                      type="button"
                      aria-label="分组记录数统计"
                      onClick={(event) => openGroupStatMenu(event, group.key, "recordCount")}
                    >
                      {layout.showGroupRecordCount ? <span>{group.recordIndices.length} 条</span> : null}
                      <DownOutlined aria-hidden="true" />
                    </button>
                  </div>
                  {summaryLayouts.map((sum) => (
                    <div
                      className={`data-grid-group-summary${sum.aggregation === "none" ? " is-hidden" : ""}`}
                      key={sum.fieldId}
                      style={{ left: sum.left, width: sum.width }}
                    >
                      <button
                        className={`data-grid-group-stat-trigger${sum.aggregation === "none" ? " is-hidden" : ""}`}
                        type="button"
                        aria-label={`${sum.fieldName}分组统计`}
                        onClick={(event) => openGroupStatMenu(event, group.key, "aggregation", sum.fieldId)}
                      >
                        {sum.aggregation === "sum" ? (
                          <span className="data-grid-group-summary-value">
                            {renderCellValue(sum.field, sum.value)}
                          </span>
                        ) : null}
                        <DownOutlined aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              );
            }
            const row = rows[item.recordIndex!]!;
            return (
              <div
                className={[
                  "data-grid-row",
                  searchMatchIds?.has(row.original.id) ? "search-match" : "",
                  rowFillColors.has(row.original.id) ? `row-fill-${rowFillColors.get(row.original.id)}` : "",
                ].filter(Boolean).join(" ")}
                role="row"
                aria-rowindex={item.recordIndex! + 2}
                data-record-id={row.original.id}
                key={row.id}
                style={{ height: virtualRow.size, transform: `translateY(${virtualRow.start}px)` }}
              >
                {row.getVisibleCells().map((cell) => (
                  <div
                    className={[
                      "data-grid-cell",
                      frozenPositions.has(cell.column.id) || cell.column.id === "rowGutter" ? "sticky" : "",
                      cell.column.id === "rowGutter" && selectedIds.has(row.original.id) ? "row-selected" : "",
                    ].filter(Boolean).join(" ")}
                    role="gridcell"
                    key={cell.id}
                    style={{
                      width: cell.column.getSize(),
                      ...stickyStyle(cell.column.id),
                      ...(frozenPositions.has(cell.column.id) || cell.column.id === "rowGutter"
                        ? {}
                        : { scrollSnapAlign: "start", scrollMarginLeft: "var(--data-grid-frozen-width)" }),
                    }}
                  >
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
          {loadingMore ? <div className="data-grid-loading-more">正在加载更多记录...</div> : null}
        </div>
      </div>
      <footer className="data-grid-footer" aria-label="记录统计">
        {searchActive && searchMatchIds ? `命中 ${searchMatchCount ?? searchMatchIds.size} 条，保留 ${total} 条记录` : searchActive ? `${total} 条结果` : `${total} 条记录`}
      </footer>
    </div>
    {typeof document !== "undefined" && groupMenu && menuGroup ? createPortal(
      <div
        aria-label={`${menuGroup.label} 分组操作`}
        className="data-grid-group-context-menu"
        data-group-context-menu={menuGroup.key}
        onContextMenu={(event) => event.preventDefault()}
        ref={groupMenuRef}
        role="menu"
        style={{ left: groupMenu.left, top: groupMenu.top }}
        tabIndex={-1}
      >
        <button
          onClick={() => {
            setGroupExpanded(menuGroup.key, !menuGroupExpanded);
            closeGroupMenu();
          }}
          role="menuitem"
          type="button"
        >
          <span className="data-grid-group-menu-icon" aria-hidden="true">
            {menuGroupExpanded ? <RightOutlined /> : <DownOutlined />}
          </span>
          <span>{menuGroupExpanded ? "收起此分组" : "展开此分组"}</span>
        </button>
        <button
          onClick={() => {
            setExpandedGroups(new Set(groupSummaries.map((group) => group.key)));
            closeGroupMenu();
          }}
          role="menuitem"
          type="button"
        >
          <span className="data-grid-group-menu-icon" aria-hidden="true"><DownOutlined /></span>
          <span>展开所有分组</span>
        </button>
        <button
          onClick={() => {
            setExpandedGroups(new Set());
            closeGroupMenu();
          }}
          role="menuitem"
          type="button"
        >
          <span className="data-grid-group-menu-icon" aria-hidden="true"><RightOutlined /></span>
          <span>收起所有分组</span>
        </button>
      </div>,
      document.body,
    ) : null}
    {typeof document !== "undefined" && groupStatMenu && statMenuGroup ? createPortal(
      <div
        aria-label={`${statMenuGroup.label} 分组统计设置`}
        className="data-grid-group-stat-menu"
        onContextMenu={(event) => event.preventDefault()}
        ref={groupStatMenuRef}
        role="menu"
        style={{ left: groupStatMenu.left, top: groupStatMenu.top }}
        tabIndex={-1}
      >
        {groupStatMenu.kind === "recordCount" ? (
          <>
            <button
              aria-checked={layout.showGroupRecordCount === false}
              onClick={() => {
                onViewConfigChange?.({ ...layout, showGroupRecordCount: false });
                closeGroupStatMenu();
              }}
              role="menuitemradio"
              type="button"
            >
              <span className="data-grid-group-stat-check" aria-hidden="true">{layout.showGroupRecordCount === false ? <CheckOutlined /> : null}</span>
              <span>不展示</span>
            </button>
            <button
              aria-checked={layout.showGroupRecordCount !== false}
              onClick={() => {
                onViewConfigChange?.({ ...layout, showGroupRecordCount: true });
                closeGroupStatMenu();
              }}
              role="menuitemradio"
              type="button"
            >
              <span className="data-grid-group-stat-check" aria-hidden="true">{layout.showGroupRecordCount !== false ? <CheckOutlined /> : null}</span>
              <span>记录总数</span>
            </button>
            {aggregateSortKey ? (['asc', 'desc'] as const).map((direction) => (
              <button
                key={direction}
                aria-checked={layout.aggregateSort?.key === aggregateSortKey && layout.aggregateSort.direction === direction}
                onClick={() => {
                  onViewConfigChange?.({ ...layout, aggregateSort: { key: aggregateSortKey, direction } });
                  closeGroupStatMenu();
                }}
                role="menuitemradio"
                type="button"
              >
                <span className="data-grid-group-stat-check" aria-hidden="true">{layout.aggregateSort?.key === aggregateSortKey && layout.aggregateSort.direction === direction ? <CheckOutlined /> : null}</span>
                <span>{direction === "asc" ? "按记录数量升序" : "按记录数量降序"}</span>
              </button>
            )) : null}
          </>
        ) : statMenuSum ? (
          <>
            <button
              aria-checked={statMenuSum.aggregation === "none"}
              onClick={() => {
                onViewConfigChange?.({
                  ...layout,
                  groupAggregations: { ...layout.groupAggregations, [statMenuSum.fieldId]: "none" },
                });
                closeGroupStatMenu();
              }}
              role="menuitemradio"
              type="button"
            >
              <span className="data-grid-group-stat-check" aria-hidden="true">{statMenuSum.aggregation === "none" ? <CheckOutlined /> : null}</span>
              <span>不展示</span>
            </button>
            <button
              aria-checked={statMenuSum.aggregation === "sum"}
              onClick={() => {
                onViewConfigChange?.({
                  ...layout,
                  groupAggregations: { ...layout.groupAggregations, [statMenuSum.fieldId]: "sum" },
                });
                closeGroupStatMenu();
              }}
              role="menuitemradio"
              type="button"
            >
              <span className="data-grid-group-stat-check" aria-hidden="true">{statMenuSum.aggregation === "sum" ? <CheckOutlined /> : null}</span>
              <span>求和</span>
            </button>
            {aggregateSortKey ? (['asc', 'desc'] as const).map((direction) => (
              <button
                key={direction}
                aria-checked={layout.aggregateSort?.key === aggregateSortKey && layout.aggregateSort.direction === direction}
                onClick={() => {
                  onViewConfigChange?.({ ...layout, aggregateSort: { key: aggregateSortKey, direction } });
                  closeGroupStatMenu();
                }}
                role="menuitemradio"
                type="button"
              >
                <span className="data-grid-group-stat-check" aria-hidden="true">{layout.aggregateSort?.key === aggregateSortKey && layout.aggregateSort.direction === direction ? <CheckOutlined /> : null}</span>
                <span>{direction === "asc" ? `按${statMenuSum.fieldName}升序` : `按${statMenuSum.fieldName}降序`}</span>
              </button>
            )) : null}
          </>
        ) : null}
      </div>,
      document.body,
    ) : null}
    </>
    </GridInteractionContext.Provider>
    </EditorInteractionBoundary>
  );
}
