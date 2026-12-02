import type { GridViewDto } from "@internal-multitable/shared";

import type { ManagedTable } from "../../services/api-client";

export interface BusinessSurface {
  key: string;
  title: string;
  tableName: string;
  viewName: string;
  viewLabel: string;
  internalViewNames: string[];
}

const CONTRACT_TABLE = "客户合同信息总表";
const STANDARDS_TABLE = "标准库";
const UNITS_TABLE = "单位信息库";
const PARTICIPANT_IMPORTS_TABLE = "参编名单导入表";

export const BUSINESS_SURFACES: BusinessSurface[] = [
  {
    key: "contracts-overview",
    title: CONTRACT_TABLE,
    tableName: CONTRACT_TABLE,
    viewName: "全部合同",
    viewLabel: "全部合同",
    internalViewNames: ["全部合同", "全部记录"],
  },
  {
    key: "customer-management",
    title: "客户管理表",
    tableName: "客户管理表",
    viewName: "按客户分组",
    viewLabel: "按客户分组",
    internalViewNames: ["按客户分组", "全部记录"],
  },
  {
    key: "contract-management",
    title: "标准管理表",
    tableName: "合同管理表",
    viewName: "按标准分组",
    viewLabel: "按标准分组",
    internalViewNames: ["按标准分组", "全部标准", "全部记录"],
  },
  {
    key: "standards",
    title: STANDARDS_TABLE,
    tableName: STANDARDS_TABLE,
    viewName: "全部标准",
    viewLabel: "全部标准",
    internalViewNames: ["全部标准", "全部记录"],
  },
  {
    key: "units",
    title: UNITS_TABLE,
    tableName: UNITS_TABLE,
    viewName: "全部单位",
    viewLabel: "全部单位",
    internalViewNames: ["全部单位", "全部记录"],
  },
  {
    key: "participant-imports",
    title: PARTICIPANT_IMPORTS_TABLE,
    tableName: PARTICIPANT_IMPORTS_TABLE,
    viewName: "全部记录",
    viewLabel: "全部记录",
    internalViewNames: ["全部记录"],
  },
];

export interface ResolvedBusinessSurface extends BusinessSurface {
  table: ManagedTable;
  view: GridViewDto;
}

export function resolveBusinessSurfaces(
  tables: ManagedTable[],
  viewsByTableId: Map<string, GridViewDto[]>,
): ResolvedBusinessSurface[] {
  return BUSINESS_SURFACES.flatMap((surface) => {
    const table = tables.find((candidate) => candidate.name === surface.tableName);
    const tableViews = table ? viewsByTableId.get(table.id) : undefined;
    const view = tableViews?.find((candidate) => candidate.name === surface.viewName)
      ?? tableViews?.find((candidate) => surface.internalViewNames.includes(candidate.name));
    return table && view ? [{ ...surface, table, view }] : [];
  });
}

export function findActiveBusinessSurface(
  surfaces: ResolvedBusinessSurface[],
  tableId: string,
  viewId: string | null,
): ResolvedBusinessSurface | null {
  return surfaces.find((surface) => surface.table.id === tableId && surface.view.id === viewId)
    ?? surfaces.find((surface) => surface.table.id === tableId)
    ?? null;
}

export function surfaceHref(surface: ResolvedBusinessSurface): string {
  return `/tables/${surface.table.slug ?? surface.table.id}?view=${encodeURIComponent(surface.view.id)}`;
}
