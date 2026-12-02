import type { GridViewDto } from "@internal-multitable/shared";
import { describe, expect, it } from "vitest";

import { resolveBusinessSurfaces, surfaceHref } from "./business-surfaces";
import type { ManagedTable } from "../../services/api-client";

const view = (id: string, tableId: string, name: string): GridViewDto => ({
  id,
  tableId,
  name,
  type: "grid",
  position: 0,
  config: {
    filterConjunction: "all", hiddenFieldIds: [], fieldOrder: [], columnWidths: {}, frozenFieldIds: [],
    searchMode: "results_only", fillRules: [], groupAggregations: {}, expandedGroupKeys: [], showGroupRecordCount: true,
  },
  filters: [],
  sorts: [],
  groups: [],
  createdBy: null,
  createdAt: "2026-08-12T00:00:00.000Z",
  updatedAt: "2026-08-12T00:00:00.000Z",
});

describe("business surfaces", () => {
  it("maps Standard management business tables to their independent workspace entries", () => {
    const tables = [
      { id: "contracts", slug: "customer-contract", name: "客户合同信息总表" },
      { id: "customers", slug: "customer", name: "客户管理表" },
      { id: "contract-management", slug: "standard", name: "合同管理表" },
      { id: "standards", slug: "standard-library", name: "标准库" },
      { id: "units", slug: "organization-library", name: "单位信息库" },
      { id: "participant-imports", slug: "participant-import", name: "参编名单导入表" },
    ] as ManagedTable[];
    const views = new Map([
      ["contracts", [view("all", "contracts", "全部记录")]],
      ["customers", [view("customers-all", "customers", "全部记录")]],
      ["contract-management", [view("contracts-all", "contract-management", "全部记录")]],
      ["standards", [view("standards-all", "standards", "全部记录")]],
      ["units", [view("units-all", "units", "全部记录")]],
      ["participant-imports", [view("participant-imports-all", "participant-imports", "全部记录")]],
    ]);

    const surfaces = resolveBusinessSurfaces(tables, views);
    expect(surfaces.map((surface) => surface.title)).toEqual([
      "客户合同信息总表",
      "客户管理表",
      "标准管理表",
      "标准库",
      "单位信息库",
      "参编名单导入表",
    ]);
    expect(surfaceHref(surfaces[0]!)).toBe("/tables/customer-contract?view=all");
  });
});
