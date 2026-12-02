import type {
  BatchWriteRecordsRequest,
  BatchWriteRecordsResponse,
  EffectiveTablePermission,
  FieldDefinition,
  GridDensity,
  ViewConfig,
  ViewGroup,
  TableRecordDto,
} from "@internal-multitable/shared";

export type GridPermission = EffectiveTablePermission;
export type { GridDensity };

export interface GridCellCoordinate {
  rowIndex: number;
  columnIndex: number;
}

export interface GridCellId {
  rowId: string;
  columnId: string;
}

export interface GridEditingSession extends GridCellId {
  source: "mouse" | "keyboard";
}

export type EditCapability =
  | { editable: true }
  | { editable: false; reason: "READ_ONLY_FIELD" | "GROUP_ROW" | "NO_SOURCE_CONTRACT" | "MULTIPLE_SOURCE_CONTRACTS" | "NO_PERMISSION" | "NO_EDITOR" | "RELATION_ACCESS" };

export interface GridRange {
  anchor: GridCellCoordinate;
  extent: GridCellCoordinate;
}

export interface DataGridProps {
  fields: FieldDefinition[];
  allFields?: FieldDefinition[];
  records: TableRecordDto[];
  total: number;
  permission: GridPermission;
  loading: boolean;
  loadingMore: boolean;
  searchActive: boolean;
  searchQuery?: string;
  searchMatchIds?: ReadonlySet<string>;
  searchMatchCount?: number;
  stateResetKey?: string;
  relationTargetAccess?: Record<string, boolean>;
  readOnlyEmptyAttachments?: boolean;
  viewConfig?: ViewConfig;
  groups?: ViewGroup[];
  onViewConfigChange?(config: ViewConfig): void;
  onLoadMore(): void;
  onOpenRecord(record: TableRecordDto): void;
  onPrimaryFieldClick?(record: TableRecordDto): void;
  onOpenAttachment?(record: TableRecordDto, field: FieldDefinition): void;
  onSelectionChange(records: TableRecordDto[]): void;
  onUpdateCell(
    record: TableRecordDto,
    field: FieldDefinition,
    value: unknown,
  ): Promise<TableRecordDto>;
  resolveEditCapability?(record: TableRecordDto, field: FieldDefinition): EditCapability;
  onBatchWrite(input: BatchWriteRecordsRequest): Promise<BatchWriteRecordsResponse>;
  onMutationError(error: unknown, recordId?: string, source?: "cell" | "paste"): void;
}
