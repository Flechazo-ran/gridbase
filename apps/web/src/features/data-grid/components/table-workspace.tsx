"use client";

import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  DeleteOutlined,
  EditOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  PlusOutlined,
  TableOutlined,
} from "@ant-design/icons";
import { Alert, Button, ConfigProvider, Input, Modal, Result, Space, Tooltip, Typography, message } from "antd";
import type {
  BatchWriteRecordsRequest,
  EffectiveTablePermission,
  FieldDefinition,
  GridViewDto,
  JsonValue,
  PersonalViewDto,
  RecordQueryRequest,
  TableRecordDto,
} from "@internal-multitable/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";

import { useAuth } from "../../../auth/auth-context";
import { AccountMenu } from "../../../components/account-menu";
import { BrandIcon } from "../../../components/brand-icon";
import { AuthLoading } from "../../../components/auth-loading";
import {
  ApiClientError,
  fieldsApi,
  recordsApi,
  tablesApi,
  type ManagedTable,
} from "../../../services/api-client";
import * as apiClient from "../../../services/api-client";
import {
  findActiveBusinessSurface,
  resolveBusinessSurfaces,
  surfaceHref,
} from "../business-surfaces";
import { cloneDefinition, effectiveFieldOrder, type EffectiveViewDefinition } from "../view-definition";
import {
  WORKSPACE_SIDEBAR_MAX_WIDTH,
  WORKSPACE_SIDEBAR_MIN_WIDTH,
  WORKSPACE_SIDEBAR_CHANGE_EVENT,
  DEFAULT_WORKSPACE_SIDEBAR_STATE,
  clampWorkspaceSidebarWidth,
  parseWorkspaceSidebarSnapshot,
  readWorkspaceSidebarState,
  workspaceSidebarSnapshot,
  writeWorkspaceSidebarCollapsed,
  writeWorkspaceSidebarWidth,
} from "../workspace-sidebar-state";
import { useTableRecords } from "../hooks/use-table-records";
import { BusinessPageHeader, businessSurfaceIcon } from "./business-page-header";
import { DataGrid } from "./data-grid";
import { DataGridToolbar } from "./data-grid-toolbar";
import { ExportDialog, ImportWizard } from "./import-export-dialogs";
import { ParticipantImportWorkflow } from "./participant-import-workflow";
import { RecordDrawer } from "./record-drawer";
import { AttachmentFieldPanel } from "./attachment-field-panel";
import { StandardDetailDrawer } from "./standard-detail-drawer";
import { ViewTools } from "./view-tools";
import { businessTableDisplayName } from "../../../utils/business-names";

interface MutationAlert {
  message: string;
  recordId?: string;
  source?: "cell" | "delete" | "paste";
}

const permissionLabels: Record<EffectiveTablePermission, string> = {
  unauthorized: "未授权",
  view: "只读",
  edit: "编辑",
  manage: "管理",
  admin: "管理员",
};

const DERIVED_BUSINESS_TABLES = new Set(["客户管理表", "合同管理表"]);
const DERIVED_EDITABLE_FIELD_NAMES = new Set(["客户单位", "标准名称", "负责人", "合同金额", "已支付金额", "签订时间", "备注"]);
const PARTICIPANT_IMPORTS_TABLE = "参编名单导入表";
const permissionRank: Record<EffectiveTablePermission, number> = { unauthorized: 0, view: 1, edit: 2, manage: 3, admin: 4 };

const defaultSidebarSnapshot = workspaceSidebarSnapshot(DEFAULT_WORKSPACE_SIDEBAR_STATE);

function subscribeWorkspaceSidebar(onStoreChange: () => void): () => void {
  window.addEventListener("storage", onStoreChange);
  window.addEventListener(WORKSPACE_SIDEBAR_CHANGE_EVENT, onStoreChange);
  return () => {
    window.removeEventListener("storage", onStoreChange);
    window.removeEventListener(WORKSPACE_SIDEBAR_CHANGE_EVENT, onStoreChange);
  };
}

function getWorkspaceSidebarSnapshot(): string {
  return workspaceSidebarSnapshot(readWorkspaceSidebarState(window.localStorage));
}

function publishWorkspaceSidebarChange(): void {
  window.dispatchEvent(new Event(WORKSPACE_SIDEBAR_CHANGE_EVENT));
}

function isExplicitCellClear(field: FieldDefinition, value: unknown): boolean {
  if (field.fieldType !== "text" && field.fieldType !== "long_text" && field.fieldType !== "date") return false;
  return value === null || (typeof value === "string" && value.trim() === "");
}

function isContractFinancialField(field: FieldDefinition): boolean {
  return field.name === "合同金额" || field.name === "累计到账金额";
}

function mergeDerivedCellUpdate(
  record: TableRecordDto,
  field: FieldDefinition,
  value: unknown,
  sourceRecord: TableRecordDto,
  fields: FieldDefinition[],
): TableRecordDto {
  const data = { ...record.data };
  if (isExplicitCellClear(field, value) || value === null || value === undefined) delete data[field.id];
  else data[field.id] = value as JsonValue;

  if (field.name === "合同金额" || field.name === "已支付金额") {
    const amountField = fields.find((candidate) => candidate.name === "合同金额");
    const receivedField = fields.find((candidate) => candidate.name === "已支付金额");
    const remainingField = fields.find((candidate) => candidate.name === "未支付金额");
    const amount = amountField && typeof data[amountField.id] === "number" ? data[amountField.id] as number : 0;
    const received = receivedField && typeof data[receivedField.id] === "number" ? data[receivedField.id] as number : 0;
    if (remainingField) data[remainingField.id] = amount - received;
  }

  return {
    ...record,
    version: sourceRecord.version,
    updatedBy: sourceRecord.updatedBy,
    updatedAt: sourceRecord.updatedAt,
    data,
    sourceContracts: record.sourceContracts?.map((source) => source.recordId === sourceRecord.id
      ? { ...source, version: sourceRecord.version }
      : source),
  };
}

export function TableWorkspace({ tableId, tableSlug, headerNav }: { tableId: string; tableSlug?: string; headerNav?: ReactNode }) {
  const router = useRouter();
  const { loading: authLoading, user } = useAuth();
  const [tables, setTables] = useState<ManagedTable[]>([]);
  const [fields, setFields] = useState<FieldDefinition[]>([]);
  const [views, setViews] = useState<GridViewDto[]>([]);
  const [viewsByTableId, setViewsByTableId] = useState<Map<string, GridViewDto[]>>(new Map());
  const [currentViewId, setCurrentViewId] = useState<string | null>(null);
  const [effectiveDefinition, setEffectiveDefinition] = useState<EffectiveViewDefinition | null>(null);
  const [personalDefinition, setPersonalDefinition] = useState<EffectiveViewDefinition | null>(null);
  const [tool, setTool] = useState<"filter" | "sort" | "group" | "fields" | "fill" | null>(null);
  const [viewDialog, setViewDialog] = useState<"create" | "rename" | null>(null);
  const [viewName, setViewName] = useState("");
  const [loadedTableId, setLoadedTableId] = useState("");
  const [metadataError, setMetadataError] = useState<unknown>(null);
  const [searchDraft, setSearchDraft] = useState("");
  const [search, setSearch] = useState("");
  const [selectedRecords, setSelectedRecords] = useState<TableRecordDto[]>([]);
  const [drawerMode, setDrawerMode] = useState<"create" | "detail" | null>(null);
  const [drawerRecord, setDrawerRecord] = useState<TableRecordDto | null>(null);
  const [attachmentCell, setAttachmentCell] = useState<{ field: FieldDefinition; record: TableRecordDto } | null>(null);
  const [mutationAlert, setMutationAlert] = useState<MutationAlert | null>(null);
  const [transferDialog, setTransferDialog] = useState<"import" | "export" | null>(null);
  const [autoSaveStatus, setAutoSaveStatus] = useState<"idle" | "saving" | "error">("idle");
  const autoSaveTimerRef = useRef<number | null>(null);
  const definitionInteractionRef = useRef(false);
  const definitionReadyRef = useRef(false);
  const sidebarSnapshot = useSyncExternalStore(
    subscribeWorkspaceSidebar,
    getWorkspaceSidebarSnapshot,
    () => defaultSidebarSnapshot,
  );
  const persistedSidebar = useMemo(
    () => parseWorkspaceSidebarSnapshot(sidebarSnapshot),
    [sidebarSnapshot],
  );
  const [draggedSidebarWidth, setDraggedSidebarWidth] = useState<number | null>(null);
  const sidebarCollapsed = persistedSidebar.collapsed;
  const sidebarWidth = draggedSidebarWidth ?? persistedSidebar.width;
  const [resizingSidebar, setResizingSidebar] = useState(false);
  const sidebarDrag = useRef<{ startX: number; startWidth: number } | null>(null);
  const sidebarWidthRef = useRef(persistedSidebar.width);
  const [messageApi, messageContext] = message.useMessage();
  const [modalApi, modalContext] = Modal.useModal();

  const table = useMemo(() => tables.find((candidate) => candidate.id === tableId), [tableId, tables]);
  const tablePath = tableSlug ?? table?.slug ?? tableId;
  const selectedView = useMemo(() => views.find((view) => view.id === currentViewId) ?? null, [currentViewId, views]);
  const defaultDefinition = useMemo(() => selectedView ? cloneDefinition(selectedView) : null, [selectedView]);
  const query = useMemo<RecordQueryRequest>(() => ({
    search,
    filterConjunction: effectiveDefinition?.config.filterConjunction ?? "all",
    filters: effectiveDefinition?.filters ?? [],
    sorts: effectiveDefinition?.sorts ?? [],
    groups: effectiveDefinition?.groups ?? [],
    aggregateSort: effectiveDefinition?.config.aggregateSort,
  }), [
    effectiveDefinition?.config.filterConjunction,
    effectiveDefinition?.filters,
    effectiveDefinition?.groups,
    effectiveDefinition?.config.aggregateSort,
    effectiveDefinition?.sorts,
    search,
  ]);
  const recordState = useTableRecords(
    tableId,
    query,
    loadedTableId === tableId && tables.some((candidate) => candidate.id === tableId),
  );
  const businessSurfaces = useMemo(
    () => resolveBusinessSurfaces(tables, viewsByTableId),
    [tables, viewsByTableId],
  );
  const activeSurface = useMemo(
    () => findActiveBusinessSurface(businessSurfaces, tableId, currentViewId),
    [businessSurfaces, currentViewId, tableId],
  );
  const businessNavGroups = useMemo(() => [
    {
      label: "合同业务",
      surfaces: businessSurfaces.filter((surface) => [
        "contracts-overview",
        "customer-management",
        "contract-management",
      ].includes(surface.key)),
    },
    {
      label: "基础数据",
      surfaces: businessSurfaces.filter((surface) => [
        "standards",
        "units",
        "participant-imports",
      ].includes(surface.key)),
    },
  ], [businessSurfaces]);
  const fallbackGenericTables = businessSurfaces.length === 0 ? tables : [];
  const visibleViews = useMemo(() => {
    if (!activeSurface) return views;
    const allowed = new Set(activeSurface.internalViewNames);
    return views.filter((view) => allowed.has(view.name));
  }, [activeSurface, views]);
  const metadataLoading = loadedTableId !== tableId;
  const permission: EffectiveTablePermission = user?.isAdmin
    ? "admin"
    : table?.effectivePermission ?? "unauthorized";
  const derivedReadOnly = table ? DERIVED_BUSINESS_TABLES.has(table.name) : false;
  const dataGridPermission: EffectiveTablePermission = permission;
  const canEdit = permission === "edit" || permission === "manage" || permission === "admin";
  const canDelete = !derivedReadOnly && (permission === "manage" || permission === "admin");
  const canSaveView = permission !== "unauthorized";
  const canManageSharedViews = permission === "manage" || permission === "admin";
  const canTransfer = !derivedReadOnly && (permission === "manage" || permission === "admin");
  const canImport = !derivedReadOnly && (permission === "edit" || permission === "manage" || permission === "admin");
  const canExportTemplate = !derivedReadOnly && (permission === "edit" || permission === "manage" || permission === "admin");
  const sourceContractPermission = tables.find((candidate) => candidate.name === "客户合同信息总表")?.effectivePermission;
  const canEditAttachments = user?.isAdmin === true || sourceContractPermission === "edit" || sourceContractPermission === "manage";
  const canEditDerivedAttachments = (table?.name === "客户管理表" || table?.name === "合同管理表") && canEditAttachments;
  const participantImport = table?.name === PARTICIPANT_IMPORTS_TABLE;
  const standardTable = tables.find((candidate) => candidate.name === "标准库") ?? null;
  const participantImportAccess = useMemo(() => {
    const granted = (name: string, rank: number) => {
      const candidate = tables.find((entry) => entry.name === name);
      return user?.isAdmin === true || Boolean(candidate && permissionRank[candidate.effectivePermission] >= rank);
    };
    return {
      preview: granted(PARTICIPANT_IMPORTS_TABLE, 1) && granted("标准库", 1),
      commit: granted(PARTICIPANT_IMPORTS_TABLE, 2) && granted("标准库", 2),
      createUnits: granted("单位信息库", 2),
    };
  }, [tables, user?.isAdmin]);
  const downloadTemplate = useCallback(async () => {
    try {
      const result = await apiClient.importExportApi.template(tableId);
      const url = URL.createObjectURL(result.blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = result.filename;
      document.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      void messageApi.success("空白导入模板已生成");
    } catch (error: unknown) {
      void messageApi.error(error instanceof Error ? error.message : "模板下载失败");
    }
  }, [messageApi, tableId]);
  const aggregateFinancialSort = effectiveDefinition?.config.aggregateSort?.key === "contract_amount_sum"
    || effectiveDefinition?.config.aggregateSort?.key === "received_amount_sum";
  const queryActive = Boolean(search || effectiveDefinition?.filters.length || effectiveDefinition?.sorts.length || effectiveDefinition?.groups.length || aggregateFinancialSort);
  const queryFieldIds = useMemo(() => new Set([
    ...(effectiveDefinition?.filters ?? []).map((filter) => filter.fieldId),
    ...(effectiveDefinition?.sorts ?? []).map((sort) => sort.fieldId),
    ...(effectiveDefinition?.groups ?? []).map((group) => group.fieldId),
  ]), [effectiveDefinition?.filters, effectiveDefinition?.groups, effectiveDefinition?.sorts]);
  const financialQueryFieldIds = useMemo(() => new Set(fields
    .filter((field) => ["合同金额", "累计到账金额", "剩余应收", "付款状态"].includes(field.name))
    .map((field) => field.id)), [fields]);
  const relationTargetAccess = useMemo(
    () => Object.fromEntries(fields
      .filter((field) => field.fieldType === "relation")
      .map((field) => [
        field.id,
        user?.isAdmin === true || tables.some((candidate) => candidate.id === field.config.targetTableId),
      ])),
    [fields, tables, user?.isAdmin],
  );
  const businessFields = useMemo(
    () => table?.name === "客户合同信息总表"
      ? fields.filter((field) => field.name !== "系统记录标识")
      : fields,
    [fields, table?.name],
  );
  const gridFields = useMemo(
    () => derivedReadOnly
      ? fields.map((field) => DERIVED_EDITABLE_FIELD_NAMES.has(field.name) ? { ...field, readonly: false } : field)
      : fields,
    [derivedReadOnly, fields],
  );

  useEffect(() => {
    if (authLoading) return;
    if (!user) router.replace("/login");
  }, [authLoading, router, user]);

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(searchDraft.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [searchDraft]);

  useEffect(() => {
    if (!user || !tableId) return;
    definitionReadyRef.current = false;
    definitionInteractionRef.current = false;
    const controller = new AbortController();
    void tablesApi.list(controller.signal)
      .then(async (nextTables) => {
        if (!nextTables.some((candidate) => candidate.id === tableId)) {
          return { nextTables, nextFields: [], tableViews: [] as Array<readonly [string, GridViewDto[]]>, personalView: null };
        }
        const [nextFields, tableViews, personalView] = await Promise.all([
          fieldsApi.list(tableId, true, controller.signal),
          Promise.all(nextTables.map(async (candidate) => [
            candidate.id,
            apiClient.viewsApi?.list
              ? await apiClient.viewsApi.list(candidate.id, controller.signal)
              : [],
          ] as const)),
          apiClient.viewsApi.personal(tableId, controller.signal),
        ]);
        return { nextTables, nextFields, tableViews, personalView };
      })
      .then(({ nextTables, nextFields, tableViews, personalView }) => {
        const nextViewsByTableId = new Map(tableViews);
        const nextViews = nextViewsByTableId.get(tableId) ?? [];
        const normalizedDefinitions = new Map(
          nextViews.map((view) => [view.id, cloneDefinition(view)]),
        );
        setTables(nextTables);
        setFields(nextFields);
        setViews(nextViews);
        setViewsByTableId(nextViewsByTableId);
        const requestedParameters = new URLSearchParams(window.location.search);
        const requested = requestedParameters.get("view");
        const requestedRecord = requestedParameters.get("record");
        const surfaceFallback = resolveBusinessSurfaces(nextTables, nextViewsByTableId)
          .find((surface) => surface.table.id === tableId)?.view.id;
        const fallback = nextViews.find((view) => view.id === requested)?.id
          ?? surfaceFallback
          ?? nextViews[0]?.id
          ?? null;
        setCurrentViewId(fallback);
        const fallbackDefinition = fallback ? normalizedDefinitions.get(fallback)! : null;
        const pageDefault = fallbackDefinition;
        const personal = personalView ? cloneDefinition(personalView as PersonalViewDto) : null;
        setPersonalDefinition(personal);
        setEffectiveDefinition(personal ?? pageDefault);
        setAutoSaveStatus("idle");
        definitionReadyRef.current = true;
        if (fallback) {
          const parameters = new URLSearchParams({ view: fallback });
          if (requestedRecord) parameters.set("record", requestedRecord);
          window.history.replaceState(null, "", `/tables/${tablePath}?${parameters.toString()}`);
        }
        setMetadataError(null);
        setLoadedTableId(tableId);
        if (requestedRecord) {
          void recordsApi.get(requestedRecord)
            .then((record) => {
              if (record.tableId !== tableId) throw new Error("记录不属于当前业务表");
              setDrawerRecord(record);
              setDrawerMode("detail");
            })
            .catch((error: unknown) => {
              void messageApi.error(error instanceof Error ? error.message : "记录详情加载失败");
            });
        }
      })
      .catch((error: unknown) => {
        if (!(error instanceof DOMException && error.name === "AbortError")) {
          setMetadataError(error);
          setLoadedTableId(tableId);
        }
      });
    return () => controller.abort();
  }, [messageApi, tableId, tablePath, user]);

  const handleMutationError = useCallback(
    (error: unknown, recordId?: string, source?: "cell" | "delete" | "paste"): void => {
      if (error instanceof ApiClientError && error.code === "RECORD_VERSION_CONFLICT") {
        setMutationAlert({
          recordId,
          source,
          message: source === "paste"
            ? "部分记录已被其他用户修改，本次粘贴未保存。"
            : source === "delete"
              ? "部分记录已被其他用户修改，本次批量删除未执行。"
              : "该记录已被其他用户修改，请加载最新数据后重新编辑。",
        });
        return;
      }
      if (error instanceof ApiClientError && error.code === "UNIQUE_FIELD_CONFLICT") {
        const fieldName = typeof error.details.fieldName === "string" ? error.details.fieldName : "字段";
        void messageApi.error(`字段“${fieldName}”的值必须唯一。`);
        return;
      }
      void messageApi.error(error instanceof Error ? error.message : "操作失败，请重试");
    },
    [messageApi],
  );

  const updateCell = useCallback(
    async (record: TableRecordDto, field: FieldDefinition, value: unknown) => {
      if (derivedReadOnly) {
        const updatedSource = await recordsApi.updateDerivedCell(tableId, record.id, field.id, {
          version: record.version,
          value: value as never,
        });
        const merged = mergeDerivedCellUpdate(record, field, value, updatedSource, fields);
        recordState.mergeRecord(merged, isExplicitCellClear(field, value) ? { clearedFieldIds: [field.id] } : undefined);
        const affectedFieldNames = field.name === "合同金额" || field.name === "已支付金额"
          ? [field.name, "未支付金额"]
          : [field.name];
        const affectedFieldIds = new Set(fields
          .filter((candidate) => affectedFieldNames.includes(candidate.name))
          .map((candidate) => candidate.id));
        const requiresDerivedRefresh = Boolean(search)
          || Boolean(aggregateFinancialSort && (field.name === "合同金额" || field.name === "已支付金额"))
          || field.name === "客户单位"
          || field.name === "标准名称"
          || [...affectedFieldIds].some((fieldId) => queryFieldIds.has(fieldId));
        if (requiresDerivedRefresh) await recordState.refresh();
        return updatedSource;
      }
      const updated = await recordsApi.updateCell(record.id, field.id, {
        version: record.version,
        value: value as never,
      });
      const mergeOptions = isExplicitCellClear(field, value) ? { clearedFieldIds: [field.id] } : undefined;
      const level3 = field.name === "客户单位" || field.name === "标准名称";
      const financialMutation = table?.name === "客户合同信息总表" && isContractFinancialField(field);
      const requiresRefresh = !financialMutation && (queryActive || table?.name === "标准库" || level3);
      const requiresFinancialRefresh = financialMutation && (Boolean(search) || aggregateFinancialSort || [...financialQueryFieldIds].some((fieldId) => queryFieldIds.has(fieldId)));
      recordState.mergeRecord(updated, mergeOptions);
      if (requiresRefresh || requiresFinancialRefresh) {
        await recordState.refresh();
        if (level3) recordState.mergeRecord(await recordsApi.get(record.id), mergeOptions);
      }
      return table?.name === "标准库" ? recordsApi.get(record.id) : updated;
    },
    [aggregateFinancialSort, derivedReadOnly, fields, financialQueryFieldIds, queryActive, queryFieldIds, recordState, search, table?.name, tableId],
  );

  const batchWrite = useCallback(
    async (input: BatchWriteRecordsRequest) => {
      const response = await recordsApi.batchWrite(tableId, input);
      if (queryActive || table?.name === "标准库") await recordState.refresh();
      else recordState.applyBatch(response);
      return response;
    },
    [queryActive, recordState, table?.name, tableId],
  );

  const updateDefinition = useCallback((updater: (current: EffectiveViewDefinition) => EffectiveViewDefinition): void => {
    definitionInteractionRef.current = true;
    setEffectiveDefinition((current) => current ? updater(current) : current);
  }, []);

  const persistPersonalView = useCallback(async (definition: EffectiveViewDefinition): Promise<void> => {
    const updated = await apiClient.viewsApi.savePersonal(tableId, {
      config: definition.config,
      filters: definition.filters,
      sorts: definition.sorts,
      groups: definition.groups,
    });
    setPersonalDefinition(cloneDefinition(updated));
  }, [tableId]);

  useEffect(() => {
    if (!definitionReadyRef.current || !definitionInteractionRef.current || !effectiveDefinition || !currentViewId || !canSaveView || loadedTableId !== tableId) return;
    definitionInteractionRef.current = false;
    if (autoSaveTimerRef.current !== null) window.clearTimeout(autoSaveTimerRef.current);
    const definition = effectiveDefinition;
    autoSaveTimerRef.current = window.setTimeout(() => {
      setAutoSaveStatus("saving");
      void persistPersonalView(definition)
        .then(() => setAutoSaveStatus("idle"))
        .catch(() => setAutoSaveStatus("error"));
    }, 500);
    return () => {
      if (autoSaveTimerRef.current !== null) window.clearTimeout(autoSaveTimerRef.current);
    };
  }, [canSaveView, currentViewId, effectiveDefinition, loadedTableId, persistPersonalView, tableId]);

  const resetPersonalView = useCallback(async (): Promise<void> => {
    if (!canSaveView) return;
    try {
      await apiClient.viewsApi.resetPersonal(tableId);
      definitionInteractionRef.current = false;
      setPersonalDefinition(null);
      setEffectiveDefinition(defaultDefinition ? cloneDefinition({ ...selectedView!, ...defaultDefinition }) : null);
      setAutoSaveStatus("idle");
      void messageApi.success("已恢复默认视图");
    } catch (error: unknown) {
      void messageApi.error(error instanceof Error ? error.message : "恢复默认视图失败");
    }
  }, [canSaveView, defaultDefinition, messageApi, selectedView, tableId]);

  const createView = useCallback(async (): Promise<void> => {
    if (!viewName.trim() || !canSaveView) return;
    try {
      const created = await apiClient.viewsApi.create(tableId, {
        name: viewName.trim(),
        config: effectiveDefinition?.config,
        filters: effectiveDefinition?.filters,
        sorts: effectiveDefinition?.sorts,
        groups: effectiveDefinition?.groups,
      });
      setViews((current) => [...current, created]);
      setCurrentViewId(created.id);
      setEffectiveDefinition(cloneDefinition(created));
      window.history.replaceState(null, "", `/tables/${tablePath}?view=${encodeURIComponent(created.id)}`);
      setViewDialog(null);
      setViewName("");
      void messageApi.success("View 已创建");
    } catch (error: unknown) {
      void messageApi.error(error instanceof Error ? error.message : "View 创建失败");
    }
  }, [canSaveView, effectiveDefinition, messageApi, tableId, tablePath, viewName]);

  const renameView = useCallback(async (): Promise<void> => {
    if (!currentViewId || !viewName.trim() || !canSaveView) return;
    try {
      const updated = await apiClient.viewsApi.update(currentViewId, { name: viewName.trim(), config: effectiveDefinition?.config, filters: effectiveDefinition?.filters, sorts: effectiveDefinition?.sorts, groups: effectiveDefinition?.groups });
      setViews((current) => current.map((view) => view.id === updated.id ? updated : view));
      setEffectiveDefinition(cloneDefinition(updated));
      setViewDialog(null);
      setViewName("");
      void messageApi.success("View 已重命名");
    } catch (error: unknown) {
      void messageApi.error(error instanceof Error ? error.message : "View 重命名失败");
    }
  }, [canSaveView, currentViewId, effectiveDefinition, messageApi, viewName]);

  const removeView = (view: GridViewDto): void => {
    if (!canSaveView) return;
    modalApi.confirm({
      title: `删除 View“${view.name}”？`,
      content: "View 将进入逻辑删除状态，底层记录不会受到影响。",
      okText: "删除",
      okButtonProps: { danger: true },
      cancelText: "取消",
      onOk: async () => {
        try {
          await apiClient.viewsApi.remove(view.id);
          const next = views.filter((candidate) => candidate.id !== view.id);
          setViews(next);
          setCurrentViewId(next[0]?.id ?? null);
          setEffectiveDefinition(next[0] ? cloneDefinition(next[0]) : null);
          if (next[0]) window.history.replaceState(null, "", `/tables/${tablePath}?view=${encodeURIComponent(next[0].id)}`);
        } catch (error: unknown) {
          void messageApi.error(error instanceof Error ? error.message : "View 删除失败");
        }
      },
    });
  };

  const reorderViews = useCallback(async (view: GridViewDto, delta: -1 | 1): Promise<void> => {
    if (!canSaveView) return;
    const index = views.findIndex((candidate) => candidate.id === view.id);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= views.length) return;
    const next = [...views];
    [next[index], next[target]] = [next[target]!, next[index]!];
    try { setViews(await apiClient.viewsApi.reorder(tableId, next.map((candidate) => candidate.id))); }
    catch (error: unknown) { void messageApi.error(error instanceof Error ? error.message : "View 排序失败"); }
  }, [canSaveView, messageApi, tableId, views]);

  const deleteSelected = (): void => {
    if (!canDelete || selectedRecords.length === 0) return;
    modalApi.confirm({
      title: `删除所选 ${selectedRecords.length} 条记录？`,
        content: "记录将被逻辑删除。当前仅选择已加载记录。",
      okText: "删除",
      okButtonProps: { danger: true },
      cancelText: "取消",
      onOk: async () => {
        try {
          if (table?.name === "标准库") {
            for (const record of selectedRecords) await apiClient.participantImportApi.deleteStandard(record.id, record.version);
          } else {
            await recordsApi.batchDelete(
              tableId,
              selectedRecords.map((record) => ({ id: record.id, version: record.version })),
            );
          }
          recordState.removeRecords(selectedRecords.map((record) => record.id));
          setSelectedRecords([]);
        } catch (error: unknown) {
          handleMutationError(error, undefined, "delete");
        }
      },
    });
  };

  const loadLatest = async (): Promise<void> => {
    if (mutationAlert?.recordId) {
      const latest = await recordsApi.get(mutationAlert.recordId);
      recordState.replaceRecord(latest);
    } else {
      await recordState.refresh();
    }
    setMutationAlert(null);
  };

  const toggleSidebar = useCallback((): void => {
    writeWorkspaceSidebarCollapsed(window.localStorage, !sidebarCollapsed);
    publishWorkspaceSidebarChange();
  }, [sidebarCollapsed]);

  const openCreateDrawer = useCallback((): void => {
    setDrawerRecord(null);
    setDrawerMode("create");
  }, []);

  const setAndPersistSidebarWidth = useCallback((width: number): void => {
    const next = clampWorkspaceSidebarWidth(width);
    sidebarWidthRef.current = next;
    writeWorkspaceSidebarWidth(window.localStorage, next);
    publishWorkspaceSidebarChange();
  }, []);

  const startSidebarResize = useCallback((event: PointerEvent<HTMLDivElement>): void => {
    if (sidebarCollapsed) return;
    sidebarDrag.current = { startX: event.clientX, startWidth: sidebarWidth };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setResizingSidebar(true);
  }, [sidebarCollapsed, sidebarWidth]);

  const resizeSidebar = useCallback((event: PointerEvent<HTMLDivElement>): void => {
    if (!sidebarDrag.current) return;
    const next = clampWorkspaceSidebarWidth(
      sidebarDrag.current.startWidth + event.clientX - sidebarDrag.current.startX,
    );
    sidebarWidthRef.current = next;
    setDraggedSidebarWidth(next);
  }, []);

  const finishSidebarResize = useCallback((event: PointerEvent<HTMLDivElement>): void => {
    if (!sidebarDrag.current) return;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    sidebarDrag.current = null;
    setResizingSidebar(false);
    writeWorkspaceSidebarWidth(window.localStorage, sidebarWidthRef.current);
    setDraggedSidebarWidth(null);
    publishWorkspaceSidebarChange();
  }, []);

  const resizeSidebarWithKeyboard = useCallback((event: KeyboardEvent<HTMLDivElement>): void => {
    let next: number | null = null;
    if (event.key === "ArrowLeft") next = sidebarWidth - 10;
    if (event.key === "ArrowRight") next = sidebarWidth + 10;
    if (event.key === "Home") next = WORKSPACE_SIDEBAR_MIN_WIDTH;
    if (event.key === "End") next = WORKSPACE_SIDEBAR_MAX_WIDTH;
    if (next === null) return;
    event.preventDefault();
    setAndPersistSidebarWidth(next);
  }, [setAndPersistSidebarWidth, sidebarWidth]);

  if (authLoading || !user) return <AuthLoading />;
  if (metadataLoading) return <AuthLoading />;
  if (metadataError || !table) {
    return (
      <div className="workspace-access-result">
        <Result
          status={metadataError instanceof ApiClientError && metadataError.status === 404 ? "404" : "403"}
          title="无法访问该数据表"
          subTitle="数据表不存在、已删除，或当前账号没有访问权限。"
          extra={<Button onClick={() => router.replace("/")}>返回工作台</Button>}
        />
      </div>
    );
  }

  return (
    <ConfigProvider
      theme={{
        token: {
          borderRadius: 6,
          colorBgContainer: "#ffffff",
          colorBgLayout: "#f5f6fa",
          colorBorder: "#e2e5ec",
          colorPrimary: "#5b5ce2",
          colorInfo: "#5b5ce2",
          colorLink: "#4f51cf",
          colorSuccess: "#218a68",
          colorWarning: "#b87916",
          colorError: "#cf4d56",
          colorText: "#202434",
          colorTextSecondary: "#687086",
          controlHeight: 34,
          fontSize: 14,
          lineHeight: 1.45,
        },
        components: {
          Button: { controlHeightSM: 30, paddingInlineSM: 9, primaryShadow: "none" },
          Input: { controlHeight: 34 },
          Modal: { titleFontSize: 16 },
        },
      }}
    >
    <div className="grid-workspace-shell">
      {messageContext}
      {modalContext}
      <div
        className={`grid-workspace-body${sidebarCollapsed ? " sidebar-collapsed" : ""}${resizingSidebar ? " sidebar-resizing" : ""}`}
        style={{ "--workspace-sidebar-width": `${sidebarCollapsed ? 72 : sidebarWidth}px` } as CSSProperties}
      >
        <aside className="table-sidebar" aria-label="数据表导航">
          <div className="table-sidebar-brand-row">
            <Link className="table-sidebar-brand" href="/" aria-label="客户合同管理系统">
              <BrandIcon />
              {!sidebarCollapsed ? <span>客户合同管理系统</span> : null}
            </Link>
            <Tooltip title={sidebarCollapsed ? "展开工作表导航" : "收起工作表导航"} placement="right">
              <button
                className={sidebarCollapsed ? "table-sidebar-expand" : "table-sidebar-collapse"}
                type="button"
                aria-label={sidebarCollapsed ? "展开工作表导航" : "收起工作表导航"}
                onClick={toggleSidebar}
              >
                {sidebarCollapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
              </button>
            </Tooltip>
          </div>
          <nav className="table-sidebar-navigation">
            {businessNavGroups.map((group) => group.surfaces.length > 0 ? (
              <div className="table-sidebar-group" key={group.label}>
                {!sidebarCollapsed ? <div className="table-sidebar-section-label">{group.label}</div> : null}
                {group.surfaces.map((surface) => (
                  <div className={`table-sidebar-item${activeSurface?.key === surface.key ? " active" : ""}`} key={surface.key}>
                    <Tooltip title={sidebarCollapsed ? surface.title : null} placement="right">
                      <Link
                        className="table-sidebar-link"
                        href={surfaceHref(surface)}
                        aria-label={sidebarCollapsed ? surface.title : undefined}
                        onClick={(event) => {
                          if (surface.table.id !== tableId) return;
                          event.preventDefault();
                          setCurrentViewId(surface.view.id);
                          setEffectiveDefinition(cloneDefinition(surface.view));
                          setSearchDraft("");
                          setSearch("");
                          window.history.replaceState(null, "", surfaceHref(surface));
                        }}
                      >
                        <span className="table-sidebar-icon" aria-hidden="true">{businessSurfaceIcon(surface.key)}</span>
                        {!sidebarCollapsed ? <span>{surface.title}</span> : null}
                      </Link>
                    </Tooltip>
                  </div>
                ))}
              </div>
            ) : null)}
            {fallbackGenericTables.length > 0 ? (
              <div className="table-sidebar-group">
                {!sidebarCollapsed ? <div className="table-sidebar-section-label">数据表</div> : null}
                {fallbackGenericTables.map((candidate) => (
                  <div className={`table-sidebar-item${candidate.id === tableId ? " active" : ""}`} key={candidate.id}>
                    <Tooltip title={sidebarCollapsed ? businessTableDisplayName(candidate.name) : null} placement="right">
                      <Link className="table-sidebar-link" href={`/tables/${candidate.slug ?? candidate.id}`} aria-label={sidebarCollapsed ? businessTableDisplayName(candidate.name) : undefined}>
                        <span className="table-sidebar-icon" aria-hidden="true"><TableOutlined /></span>
                        {!sidebarCollapsed ? <span>{businessTableDisplayName(candidate.name)}</span> : null}
                      </Link>
                    </Tooltip>
                  </div>
                ))}
              </div>
            ) : null}
            {businessSurfaces.length === 0 && fallbackGenericTables.length === 0
              ? <div className="table-sidebar-empty">暂无可访问的业务页面</div>
              : null}
          </nav>
          <div className="table-sidebar-footer">
            {headerNav ? <div className="table-sidebar-footer-links">{headerNav}</div> : null}
            <div className="workspace-account"><AccountMenu /></div>
          </div>
        </aside>
        {!sidebarCollapsed ? (
          <div
            className="table-sidebar-resizer"
            role="separator"
            aria-label="调整工作表导航宽度"
            aria-orientation="vertical"
            aria-valuemin={WORKSPACE_SIDEBAR_MIN_WIDTH}
            aria-valuemax={WORKSPACE_SIDEBAR_MAX_WIDTH}
            aria-valuenow={sidebarWidth}
            tabIndex={0}
            onKeyDown={resizeSidebarWithKeyboard}
            onPointerDown={startSidebarResize}
            onPointerMove={resizeSidebar}
            onPointerUp={finishSidebarResize}
            onPointerCancel={finishSidebarResize}
          />
        ) : null}
        <main className="grid-workspace-main">
          {activeSurface ? (
            <BusinessPageHeader
              surfaceKey={activeSurface.key}
              title={activeSurface.title}
              tableId={tableId}
              permissionLabel={permissionLabels[permission]}
              permission={permission}
              fields={fields}
              records={recordState.records}
              total={recordState.total}
              loading={recordState.loading}
              canCreate={canEdit && !participantImport && !derivedReadOnly}
              canExport={canTransfer}
              onCreate={openCreateDrawer}
              onExport={() => setTransferDialog("export")}
            />
          ) : (
            <>
              <div className="table-context-bar">
                <div className="table-context-title">
                  <TableOutlined aria-hidden="true" />
                  <Typography.Title level={1}>{businessTableDisplayName(table.name)}</Typography.Title>
                  <span className={`table-permission table-permission-${permission}`}>{permissionLabels[permission]}</span>
                </div>
                {canManageSharedViews ? (
                  <Button className="table-create-view" type="text" icon={<PlusOutlined />} onClick={() => { setViewName(""); setViewDialog("create"); }}>
                    新建视图
                  </Button>
                ) : null}
              </div>
              <div className="view-tabs-bar" role="tablist" aria-label="公共 View">
                {visibleViews.map((view, index) => (
                  <div className={`view-tab${view.id === currentViewId ? " active" : ""}`} key={view.id}>
                    <button role="tab" aria-selected={view.id === currentViewId} type="button" onClick={() => { setCurrentViewId(view.id); setEffectiveDefinition(cloneDefinition(view)); setSearchDraft(""); setSearch(""); window.history.replaceState(null, "", `/tables/${tablePath}?view=${encodeURIComponent(view.id)}`); }}>{view.name}</button>
                    {canManageSharedViews ? <Space size={0} className="view-tab-actions"><Button aria-label={`${view.name}上移`} title="上移" type="text" size="small" disabled={index === 0} icon={<ArrowUpOutlined />} onClick={() => void reorderViews(view, -1)} /><Button aria-label={`${view.name}下移`} title="下移" type="text" size="small" disabled={index === visibleViews.length - 1} icon={<ArrowDownOutlined />} onClick={() => void reorderViews(view, 1)} /><Button aria-label={`重命名${view.name}`} title="重命名" type="text" size="small" icon={<EditOutlined />} onClick={() => { setCurrentViewId(view.id); setEffectiveDefinition(cloneDefinition(view)); setViewName(view.name); setViewDialog("rename"); }} /><Button aria-label={`删除${view.name}`} title="删除" type="text" size="small" danger icon={<DeleteOutlined />} onClick={() => removeView(view)} /></Space> : null}
                  </div>
                ))}
              </div>
            </>
          )}
          {participantImport ? (
            <ParticipantImportWorkflow
              standardTableId={standardTable?.id ?? null}
              enabled={participantImportAccess.preview}
              commitEnabled={participantImportAccess.commit}
              canCreateUnits={participantImportAccess.createUnits}
              onImported={recordState.refresh}
            />
          ) : null}
          <DataGridToolbar
            permission={dataGridPermission}
            canEditCells={canEdit}
            canDelete={!derivedReadOnly && (permission === "manage" || permission === "admin")}
            search={searchDraft}
            total={recordState.total}
            selectedCount={selectedRecords.length}
            refreshing={recordState.loading}
            autoSaveStatus={autoSaveStatus}
            onCreate={openCreateDrawer}
            onDeleteSelected={deleteSelected}
            onRefresh={() => void recordState.refresh()}
            onSearch={setSearchDraft}
            onOpenFilter={() => setTool("filter")}
            onOpenSort={() => setTool("sort")}
            onOpenGroup={() => setTool("group")}
            onOpenFields={() => setTool("fields")}
            onOpenFill={() => setTool("fill")}
            hasPersonalView={personalDefinition !== null}
            onResetView={() => void resetPersonalView()}
            canTransfer={canTransfer}
            canImport={canImport}
            canExportTemplate={canExportTemplate}
            showCreate={!activeSurface && !participantImport && !derivedReadOnly}
            showImport={!participantImport}
            onImport={() => setTransferDialog("import")}
            onExport={() => setTransferDialog("export")}
            onExportTemplate={() => void downloadTemplate()}
            businessTableName={activeSurface?.tableName}
          />
          {mutationAlert ? (
            <Alert
              className="grid-conflict-alert"
              showIcon
              type="warning"
              message={mutationAlert.message}
              action={<Button onClick={() => void loadLatest()}>加载最新</Button>}
              closable
              onClose={() => setMutationAlert(null)}
            />
          ) : null}
          {recordState.error ? (
            <Alert
              className="grid-error-alert"
              showIcon
              type="error"
              message={recordState.error instanceof ApiClientError && recordState.error.code === "RELATION_TARGET_FORBIDDEN"
                ? "当前视图包含你无权访问的关联筛选条件"
                : "记录加载失败"}
              description={recordState.error instanceof ApiClientError && recordState.error.code === "RELATION_TARGET_FORBIDDEN"
                ? "请切换到其他 View，或联系管理员恢复关联目标表的查看权限。"
                : recordState.error instanceof Error ? recordState.error.message : "请稍后重试"}
              action={<Button onClick={() => void recordState.refresh()}>重试</Button>}
            />
          ) : (
            <DataGrid
              fields={effectiveDefinition ? effectiveFieldOrder(gridFields, effectiveDefinition.config) : gridFields}
              allFields={gridFields}
              records={recordState.records}
              total={recordState.total}
              permission={dataGridPermission}
              loading={recordState.loading}
              loadingMore={recordState.loadingMore}
              searchActive={Boolean(search)}
              stateResetKey={`${tableId}:${currentViewId ?? "default"}`}
              relationTargetAccess={relationTargetAccess}
              readOnlyEmptyAttachments={table.name === "合同管理表"}
              viewConfig={effectiveDefinition?.config}
              groups={effectiveDefinition?.groups}
              onViewConfigChange={(config) => updateDefinition((current) => ({ ...current, config }))}
              onLoadMore={recordState.loadMore}
              onOpenRecord={(record) => {
                setDrawerRecord(record);
                setDrawerMode("detail");
              }}
              onPrimaryFieldClick={table.name === "标准库" ? (record) => {
                setDrawerRecord(record);
                setDrawerMode("detail");
              } : undefined}
              onSelectionChange={setSelectedRecords}
              onOpenAttachment={(record, field) => setAttachmentCell({ record, field })}
              onUpdateCell={updateCell}
              resolveEditCapability={derivedReadOnly ? (record, field) => {
                if (!DERIVED_EDITABLE_FIELD_NAMES.has(field.name)) return { editable: false, reason: "READ_ONLY_FIELD" as const };
                const sourceCount = record.sourceContracts?.length ?? 0;
                if (sourceCount === 0) return { editable: false, reason: "NO_SOURCE_CONTRACT" as const };
                if (sourceCount > 1) return { editable: false, reason: "MULTIPLE_SOURCE_CONTRACTS" as const };
                return { editable: true } as const;
              } : undefined}
              onBatchWrite={batchWrite}
              onMutationError={handleMutationError}
            />
          )}
        </main>
      </div>
      {drawerMode === "detail" && drawerRecord && table?.name === "标准库" ? (
        <StandardDetailDrawer
          standardId={drawerRecord.id}
          contractTableId={tables.find((candidate) => candidate.name === "客户合同信息总表")?.id ?? null}
          unitTableId={tables.find((candidate) => candidate.name === "单位信息库")?.id ?? null}
          contractTableSlug={tables.find((candidate) => candidate.name === "客户合同信息总表")?.slug ?? null}
          unitTableSlug={tables.find((candidate) => candidate.name === "单位信息库")?.slug ?? null}
          onClose={() => setDrawerMode(null)}
          onChanged={() => void recordState.refresh()}
        />
      ) : drawerMode ? (
        <RecordDrawer
          open
          mode={drawerMode}
          record={drawerRecord}
          fields={businessFields}
          canEdit={derivedReadOnly ? false : canEdit}
          canEditAttachments={derivedReadOnly ? canEditDerivedAttachments : canEdit}
          canDelete={canDelete}
          relationTargetAccess={relationTargetAccess}
          onClose={() => setDrawerMode(null)}
          onCreate={recordState.createRecord}
          onUpdate={async (record, data) => {
            const updated = await recordsApi.update(record.id, { version: record.version, data });
            if (queryActive || table?.name === "标准库") await recordState.refresh();
            else recordState.mergeRecord(updated);
            return table?.name === "标准库" ? recordsApi.get(record.id) : updated;
          }}
          onDelete={async (record) => {
            if (table?.name === "标准库") {
              await new Promise<void>((resolve, reject) => {
                modalApi.confirm({
                  title: `删除标准“${record.data[fields.find((field) => field.isPrimary)?.id ?? ""] ?? ""}”？`,
                  content: "删除后将同步删除关联合同信息和参编名单关系，不会删除单位信息库、用户或权限。",
                  okText: "确认删除标准",
                  okButtonProps: { danger: true },
                  cancelText: "取消",
                  onOk: () => { void apiClient.participantImportApi.deleteStandard(record.id, record.version).then(() => resolve()).catch(reject); },
                  onCancel: () => reject(new Error("已取消删除")),
                });
              });
            } else {
              await recordsApi.batchDelete(tableId, [{ id: record.id, version: record.version }]);
            }
            recordState.removeRecords([record.id]);
          }}
          onReload={async (recordId) => {
            const latest = await recordsApi.get(recordId);
            recordState.replaceRecord(latest);
            return latest;
          }}
          onRecordChange={recordState.replaceRecord}
        />
      ) : null}
      <Modal
        destroyOnHidden
        footer={null}
        open={attachmentCell !== null}
        rootClassName="attachment-cell-modal"
        title="附件"
        width={540}
        onCancel={() => setAttachmentCell(null)}
      >
        {attachmentCell ? (
          <AttachmentFieldPanel
            canEdit={attachmentCell.field.readonly ? canEditDerivedAttachments : canEdit}
            field={attachmentCell.field}
            mode="detail"
            record={attachmentCell.record}
            onChange={(record) => {
              recordState.replaceRecord(record);
              setAttachmentCell((current) => current ? { ...current, record } : current);
            }}
            onConflict={() => setAttachmentCell(null)}
          />
        ) : null}
      </Modal>
      <ViewTools
        fields={fields}
        definition={effectiveDefinition ?? { config: { filterConjunction: "all", hiddenFieldIds: [], fieldOrder: [], columnWidths: {}, frozenFieldIds: [], searchMode: "results_only", fillRules: [], groupAggregations: {}, expandedGroupKeys: [], showGroupRecordCount: true }, filters: [], sorts: [], groups: [] }}
        open={tool}
        onClose={() => setTool(null)}
        onChange={(next) => { definitionInteractionRef.current = true; setEffectiveDefinition(next); }}
      />
      <ImportWizard
        open={transferDialog === "import" && !participantImport}
        tableId={tableId}
        fields={fields}
        onClose={() => setTransferDialog(null)}
        onImported={recordState.refresh}
      />
      <ExportDialog
        open={transferDialog === "export"}
        tableId={tableId}
        total={recordState.total}
        currentViewId={currentViewId}
        query={query}
        visibleFields={effectiveDefinition ? effectiveFieldOrder(fields, effectiveDefinition.config) : fields}
        onClose={() => setTransferDialog(null)}
      />
      <Modal
        rootClassName="workspace-view-modal"
        title={viewDialog === "create" ? "新建 View" : "重命名 View"}
        open={viewDialog !== null}
        okText={viewDialog === "create" ? "创建" : "保存"}
        cancelText="取消"
        onCancel={() => setViewDialog(null)}
        onOk={() => void (viewDialog === "create" ? createView() : renameView())}
      >
        <Input aria-label="View 名称" placeholder="例如：待处理" value={viewName} onChange={(event) => setViewName(event.target.value)} maxLength={120} />
      </Modal>
    </div>
    </ConfigProvider>
  );
}
