export const PACKAGE_VERSION = "0.1.0" as const;

export type ServiceStatus = "ok" | "unavailable";

export const TABLE_PERMISSIONS = ["view", "edit", "manage"] as const;

export type TablePermission = (typeof TABLE_PERMISSIONS)[number];
export type EffectiveTablePermission = TablePermission | "admin" | "unauthorized";

export const TABLE_PERMISSION_LEVELS = {
  unauthorized: 0,
  view: 10,
  edit: 20,
  manage: 30,
  admin: 100,
} as const satisfies Record<EffectiveTablePermission, number>;

export function isTablePermission(value: string): value is TablePermission {
  return TABLE_PERMISSIONS.includes(value as TablePermission);
}

export const TRASH_RESOURCE_TYPES = [
  "table",
  "field",
  "record",
  "view",
  "attachment",
] as const;
export type TrashResourceType = (typeof TRASH_RESOURCE_TYPES)[number];

export const AUDIT_RESOURCE_TYPES = [
  ...TRASH_RESOURCE_TYPES,
  "permission",
  "user",
  "import",
  "export",
  "migration",
] as const;
export type AuditResourceType = (typeof AUDIT_RESOURCE_TYPES)[number];

export const AUDIT_ACTIONS = ["CREATE", "UPDATE", "DELETE", "RESTORE", "IMPORT", "EXPORT"] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export interface TrashItemDto {
  resourceType: TrashResourceType;
  id: string;
  name: string;
  tableId: string | null;
  tableName: string | null;
  deletedAt: string;
  restorable: boolean;
  purgeable: boolean;
  blockedReason: string | null;
  metadata?: Record<string, JsonValue>;
}

export interface TrashListResponse {
  items: TrashItemDto[];
  total: number;
  page: number;
  pageSize: number;
  typeCounts?: Partial<Record<TrashResourceType, number>>;
}

export interface TrashRestoreRequest {
  expectedRecordVersion?: number | string;
}

export interface TrashPurgeRequest {
  confirmation: "PERMANENT_DELETE";
}

export interface AuditLogDto {
  id: string;
  action: AuditAction;
  actor: { id: string | null; username: string | null; displayName: string | null };
  resourceType: AuditResourceType | null;
  resourceId: string | null;
  tableId: string | null;
  recordId: string | null;
  summary: string | null;
  metadata: Record<string, JsonValue>;
  createdAt: string;
}

export interface AuditLogDetailDto extends AuditLogDto {
  before: JsonValue | null;
  after: JsonValue | null;
  ipAddress: string | null;
}

export interface AuditQuery {
  page?: number;
  pageSize?: number;
  actorId?: string;
  action?: AuditAction;
  resourceType?: AuditResourceType;
  tableId?: string;
  recordId?: string;
  from?: string;
  to?: string;
  search?: string;
}

export interface AuditListResponse {
  items: AuditLogDto[];
  total: number;
  page: number;
  pageSize: number;
}

export const ALL_FIELD_TYPES = [
  "text",
  "long_text",
  "number",
  "currency",
  "date",
  "checkbox",
  "single_select",
  "multi_select",
  "attachment",
  "relation",
  "lookup",
  "formula",
  "rollup",
] as const;

export type FieldType = (typeof ALL_FIELD_TYPES)[number];

export const BASIC_EDITABLE_FIELD_TYPES = [
  "text",
  "long_text",
  "number",
  "currency",
  "date",
  "checkbox",
  "single_select",
  "multi_select",
  "attachment",
  "relation",
  "formula",
  "lookup",
  "rollup",
] as const satisfies readonly FieldType[];

export type BasicEditableFieldType =
  (typeof BASIC_EDITABLE_FIELD_TYPES)[number];

export const PRIMARY_FIELD_ALLOWED_TYPES = [
  "text",
  "long_text",
  "number",
  "currency",
  "date",
  "single_select",
] as const satisfies readonly BasicEditableFieldType[];

export function isFieldType(value: string): value is FieldType {
  return ALL_FIELD_TYPES.includes(value as FieldType);
}

export function isBasicEditableFieldType(
  value: string,
): value is BasicEditableFieldType {
  return BASIC_EDITABLE_FIELD_TYPES.includes(value as BasicEditableFieldType);
}

export function isPrimaryFieldAllowedType(value: string): boolean {
  return PRIMARY_FIELD_ALLOWED_TYPES.includes(
    value as (typeof PRIMARY_FIELD_ALLOWED_TYPES)[number],
  );
}

export interface FieldOptionDefinition {
  id: string;
  fieldId: string;
  label: string;
  color: string | null;
  position: number;
  createdAt: string;
  isDeleted: boolean;
  deletedAt: string | null;
}

export interface FieldDefinition {
  id: string;
  tableId: string;
  name: string;
  fieldType: FieldType;
  position: number;
  required: boolean;
  readonly: boolean;
  uniqueValue: boolean;
  config: Record<string, unknown>;
  computedMeta?: ComputedFieldMeta;
  isPrimary: boolean;
  options: FieldOptionDefinition[];
  createdAt: string;
  updatedAt: string;
}

export interface AttachmentFieldConfig {
  multiple: boolean;
  maxFiles: number;
}

export type AttachmentAvailability = "available" | "missing";

export interface AttachmentDto {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  position: number;
  createdAt: string;
  available: boolean;
}

export interface AttachmentMutationResponse {
  recordId: string;
  version: RecordVersion;
  attachments: Record<string, AttachmentDto[]>;
}

export interface TableDefinition {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  position: number;
  primaryFieldId: string;
  primaryField: Pick<FieldDefinition, "id" | "name" | "fieldType">;
  fieldCount: number;
  createdAt: string;
  updatedAt: string;
  effectivePermission: TablePermission;
}

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export type RecordData = Record<string, JsonValue>;
export type RecordVersion = number;

export interface TableRecordDto {
  id: string;
  tableId: string;
  data: RecordData;
  version: RecordVersion;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
  relationDisplay?: Record<string, RelationDisplayState>;
  formulaErrors?: Record<string, FormulaRuntimeError>;
  computedAccess?: Record<string, boolean>;
  computedErrors?: Record<string, ComputedFieldError>;
  /**
   * Fact-contract provenance for a derived business row. This is display metadata,
   * never a client-authoritative write target.
   */
  sourceContracts?: Array<{ recordId: string; version: RecordVersion }>;
}

export const FORMULA_RESULT_TYPES = ["text", "number", "currency", "date", "checkbox"] as const;
export type FormulaResultType = (typeof FORMULA_RESULT_TYPES)[number];

export interface FormulaFieldConfig {
  expression: string;
  resultType: FormulaResultType;
  precision?: number;
  currency?: string;
  includeTime?: boolean;
  format?: "YYYY-MM-DD" | "YYYY/MM/DD";
}

export interface FormulaDependencyDto {
  fieldId: string;
  fieldName: string;
  fieldType: FieldType;
}

export interface FormulaValidationRequest {
  fieldId?: string;
  config: FormulaFieldConfig;
}

export interface FormulaValidationResponse {
  valid: true;
  dependencies: FormulaDependencyDto[];
  resultType: FormulaResultType;
}

export interface FormulaRuntimeError {
  code: string;
  message: string;
}

export const COMPUTED_RESULT_TYPES = FORMULA_RESULT_TYPES;
export type ComputedResultType = FormulaResultType;

export interface LookupFieldConfig {
  relationFieldId: string;
  targetFieldId: string;
}

export const ROLLUP_AGGREGATIONS = [
  "count",
  "count_non_empty",
  "sum",
  "average",
  "min",
  "max",
] as const;

export type RollupAggregation = (typeof ROLLUP_AGGREGATIONS)[number];

export interface RollupFieldConfig {
  relationFieldId: string;
  targetFieldId?: string;
  aggregation: RollupAggregation;
}

export interface ComputedFieldMeta {
  kind: "lookup" | "rollup";
  accessible: boolean;
  resultType?: ComputedResultType;
  multiple?: boolean;
  aggregation?: RollupAggregation;
  targetFieldName?: string;
  precision?: number;
  currency?: string;
  includeTime?: boolean;
  format?: "YYYY-MM-DD" | "YYYY/MM/DD";
}

export interface ComputedFieldError {
  kind: "lookup" | "rollup";
  code: string;
  message: string;
}

export type LookupComputedValue = JsonPrimitive | JsonPrimitive[];
export type RollupComputedValue = JsonPrimitive;

export interface RelationFieldConfig {
  targetTableId: string;
  multiple: boolean;
}

export interface RelationDisplayValue {
  recordId: string;
  label: string;
  isDeleted: boolean;
}

export interface RelationDisplayState {
  accessible: boolean;
  values: RelationDisplayValue[];
}

export interface RelationOptionDto {
  recordId: string;
  label: string;
  isDeleted: boolean;
}

export type RelationFieldValue = string | string[] | null;

export interface CreateRecordRequest {
  data: RecordData;
}

export interface UpdateRecordRequest {
  version: RecordVersion;
  data: RecordData;
}

export interface UpdateCellRequest {
  version: RecordVersion;
  value: JsonValue;
}

export interface RecordListResponse {
  items: TableRecordDto[];
  total: number;
  limit: number;
  offset: number;
}

export interface RecordSummaryResponse {
  total: number;
  numericSums: Record<string, number>;
  optionCounts: Record<string, Record<string, number>>;
}

export interface BatchWriteRecordUpdate {
  id: string;
  version: RecordVersion;
  data: RecordData;
}

export interface BatchWriteRecordCreate {
  clientId: string;
  data: RecordData;
}

export interface BatchWriteRecordsRequest {
  updates?: BatchWriteRecordUpdate[];
  creates?: BatchWriteRecordCreate[];
}

export interface BatchWriteRecordsResponse {
  updated: TableRecordDto[];
  created: Array<{ clientId: string; record: TableRecordDto }>;
}

export const FILTER_CONJUNCTIONS = ["all", "any"] as const;
export type FilterConjunction = (typeof FILTER_CONJUNCTIONS)[number];

export const SORT_DIRECTIONS = ["asc", "desc"] as const;
export type SortDirection = (typeof SORT_DIRECTIONS)[number];
export type GroupDirection = SortDirection;
export const MAX_VIEW_GROUPS = 2 as const;
export const AGGREGATE_SORT_KEYS = ["contract_amount_sum", "received_amount_sum", "record_count"] as const;
export type AggregateSortKey = (typeof AGGREGATE_SORT_KEYS)[number];

export const VIEW_FILTER_OPERATORS = {
  text: ["equals", "not_equals", "contains", "not_contains", "is_empty", "is_not_empty"],
  long_text: ["equals", "not_equals", "contains", "not_contains", "is_empty", "is_not_empty"],
  number: ["equals", "not_equals", "greater_than", "greater_than_or_equal", "less_than", "less_than_or_equal", "is_empty", "is_not_empty"],
  currency: ["equals", "not_equals", "greater_than", "greater_than_or_equal", "less_than", "less_than_or_equal", "is_empty", "is_not_empty"],
  date: ["equals", "before", "after", "on_or_before", "on_or_after", "is_empty", "is_not_empty"],
  checkbox: ["is_true", "is_false"],
  single_select: ["is", "is_not", "is_empty", "is_not_empty"],
  multi_select: ["contains_any", "contains_all", "contains_none", "is_empty", "is_not_empty"],
  relation: ["contains_any", "contains_all", "contains_none", "is_empty", "is_not_empty"],
} as const satisfies Partial<Record<FieldType, readonly string[]>>;

export type FilterOperator = {
  [Type in keyof typeof VIEW_FILTER_OPERATORS]: (typeof VIEW_FILTER_OPERATORS)[Type][number];
}[keyof typeof VIEW_FILTER_OPERATORS];

export const SORTABLE_FIELD_TYPES = [
  "text",
  "long_text",
  "number",
  "currency",
  "date",
  "checkbox",
  "single_select",
] as const satisfies readonly FieldType[];

export const GROUPABLE_FIELD_TYPES = [
  "text",
  "number",
  "currency",
  "date",
  "checkbox",
  "single_select",
  "relation",
] as const satisfies readonly FieldType[];

export const DEFAULT_VIEW_CONFIG = {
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
} as const satisfies ViewConfig;

export const GRID_DENSITIES = ["compact", "default", "comfortable"] as const;
export type GridDensity = (typeof GRID_DENSITIES)[number];

export const SEARCH_MODES = ["highlight", "results_only"] as const;
export type SearchMode = (typeof SEARCH_MODES)[number];

export const FILL_COLORS = ["red", "yellow", "blue", "green", "gray"] as const;
export type FillColor = (typeof FILL_COLORS)[number];

export interface ConditionalFillRule {
  id: string;
  fieldId: string;
  operator: FilterOperator;
  value?: JsonValue;
  color: FillColor;
}

export type GroupAggregation = "none" | "sum";

export interface ViewConfig {
  filterConjunction: FilterConjunction;
  hiddenFieldIds: string[];
  fieldOrder: string[];
  columnWidths: Record<string, number>;
  frozenFieldIds: string[];
  /** @deprecated Accepted only when reading legacy View configs; ignored by the UI. */
  density?: GridDensity;
  searchMode: SearchMode;
  fillRules: ConditionalFillRule[];
  groupAggregations: Record<string, GroupAggregation>;
  aggregateSort?: { key: AggregateSortKey; direction: SortDirection };
  expandedGroupKeys?: string[];
  showGroupRecordCount?: boolean;
}

export interface ViewFilter {
  id?: string;
  fieldId: string;
  operator: FilterOperator;
  value?: JsonValue;
  position?: number;
}

export interface ViewSort {
  id?: string;
  fieldId: string;
  direction: SortDirection;
  position?: number;
}

export interface AggregateSort {
  key: AggregateSortKey;
  direction: SortDirection;
}

export interface ViewGroup {
  id?: string;
  fieldId: string;
  direction: GroupDirection;
  position?: number;
}

export interface GridViewDto {
  id: string;
  tableId: string;
  name: string;
  type: "grid";
  position: number;
  config: ViewConfig;
  filters: ViewFilter[];
  sorts: ViewSort[];
  groups: ViewGroup[];
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PersonalViewDto {
  tableId: string;
  userId: string;
  config: ViewConfig;
  filters: ViewFilter[];
  sorts: ViewSort[];
  groups: ViewGroup[];
  updatedAt: string;
}

export interface RecordQueryRequest {
  search?: string;
  filterConjunction?: FilterConjunction;
  filters?: ViewFilter[];
  sorts?: ViewSort[];
  groups?: ViewGroup[];
  aggregateSort?: AggregateSort;
  limit?: number;
  offset?: number;
}

export type RecordQueryResponse = RecordListResponse;

export const IMPORT_FILE_TYPES = ["xlsx", "csv"] as const;
export type ImportFileType = (typeof IMPORT_FILE_TYPES)[number];

export const IMPORT_ENCODINGS = ["auto", "utf-8", "gb18030"] as const;
export type ImportEncoding = (typeof IMPORT_ENCODINGS)[number];
export type DetectedImportEncoding = Exclude<ImportEncoding, "auto">;

export const IMPORT_DELIMITERS = ["auto", "comma", "tab", "semicolon"] as const;
export type ImportDelimiter = (typeof IMPORT_DELIMITERS)[number];
export type DetectedImportDelimiter = Exclude<ImportDelimiter, "auto">;

export interface ImportSheetInfo {
  name: string;
  rowCount: number;
  columnCount: number;
  state: "visible" | "hidden" | "veryHidden";
}

export interface ImportColumnSuggestion {
  sourceColumnIndex: number;
  header: string;
  targetFieldId: string;
}

export interface ImportSessionPreview {
  importSessionId: string;
  file: {
    originalFilename: string;
    fileType: ImportFileType;
    size: number;
    sha256: string;
  };
  sheets: ImportSheetInfo[];
  selectedSheet: string | null;
  suggestedHeaderRow: number;
  detectedEncoding: DetectedImportEncoding | null;
  detectedDelimiter: DetectedImportDelimiter | null;
  previewRows: Array<Array<string | number | boolean | null>>;
  mappingSuggestions: ImportColumnSuggestion[];
  expiresAt: string;
}

export interface ImportColumnMapping {
  sourceColumnIndex: number;
  targetFieldId: string;
}

export interface ImportValidateRequest {
  sheetName?: string;
  headerRow: number;
  encoding?: ImportEncoding;
  delimiter?: ImportDelimiter;
  mappings: ImportColumnMapping[];
}

export interface ImportValidationError {
  rowNumber: number;
  sourceColumnIndex: number | null;
  header: string | null;
  targetFieldId: string | null;
  targetFieldName: string | null;
  code: string;
  message: string;
}

export interface ImportValidationResult {
  rowCount: number;
  blankRows: number;
  dataRows: number;
  validRows: number;
  errorRows: number;
  errorCount: number;
  warningsCount: number;
  canCommit: boolean;
  sampleNormalizedRows: RecordData[];
  errors: ImportValidationError[];
  errorsTruncated: boolean;
  validationHash: string | null;
}

export interface ImportCommitRequest extends ImportValidateRequest {
  validationHash: string;
}

export interface ImportCommitResult {
  importSessionId: string;
  createdCount: number;
}

export const EXPORT_FORMATS = ["xlsx", "csv"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export const EXPORT_SCOPES = ["table", "current_view"] as const;
export type ExportScope = (typeof EXPORT_SCOPES)[number];

export interface ExportRequest {
  format: ExportFormat;
  scope: ExportScope;
  viewId?: string;
  query?: Omit<RecordQueryRequest, "limit" | "offset">;
  fieldIds?: string[];
}
