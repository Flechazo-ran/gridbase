import "@testing-library/jest-dom/vitest";

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { FieldDefinition, TableRecordDto } from "@internal-multitable/shared";
import { describe, expect, it, vi } from "vitest";

import { recordsApi } from "../../../services/api-client";
import { BusinessPageHeader } from "./business-page-header";

vi.mock("../../../services/api-client", () => ({
  recordsApi: { summary: vi.fn() },
}));

function field(id: string, name: string): FieldDefinition {
  return {
    id,
    tableId: "contracts",
    name,
    fieldType: "currency",
    position: 0,
    required: false,
    readonly: false,
    uniqueValue: false,
    config: { currency: "CNY", precision: 2 },
    isPrimary: false,
    options: [],
    createdAt: "2026-08-15T00:00:00.000Z",
    updatedAt: "2026-08-15T00:00:00.000Z",
  };
}

const fields = [
  field("amount", "合同金额"),
  field("received", "累计到账金额"),
  field("remaining", "剩余应收"),
];

const record: TableRecordDto = {
  id: "contract-1",
  tableId: "contracts",
  data: { amount: 120000, received: 50000, remaining: 70000 },
  version: 1,
  createdBy: null,
  updatedBy: null,
  createdAt: "2026-08-15T00:00:00.000Z",
  updatedAt: "2026-08-15T00:00:00.000Z",
};

describe("BusinessPageHeader", () => {
  it("renders the frozen contract title, action, and KPI values from loaded records", async () => {
    const onCreate = vi.fn();
    vi.mocked(recordsApi.summary).mockResolvedValue({
      total: 1,
      numericSums: { amount: 120000, received: 50000, remaining: 70000 },
      optionCounts: {},
    });
    render(
      <BusinessPageHeader
        surfaceKey="contracts-overview"
        title="客户合同信息总表"
        tableId="contracts"
        permissionLabel="编辑"
        permission="edit"
        fields={fields}
        records={[record]}
        total={1}
        loading={false}
        canCreate
        onCreate={onCreate}
      />,
    );

    expect(screen.getByRole("heading", { name: "客户合同信息总表" })).toBeInTheDocument();
    expect(screen.queryByText("统一管理客户、标准、合同金额与回款信息")).not.toBeInTheDocument();
    const summary = screen.getByLabelText("客户合同信息总表统计");
    expect(within(summary).getByText("合同总数")).toBeInTheDocument();
    await waitFor(() => expect(within(summary).getByText("¥120,000")).toBeInTheDocument());
    expect(within(summary).getByText("¥50,000")).toBeInTheDocument();
    expect(within(summary).getByText("¥70,000")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /新建合同/ }));
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it("keeps derived customer management free of an independent create action", () => {
    render(
      <BusinessPageHeader
        surfaceKey="customer-management"
        title="客户管理表"
        tableId="customers"
        permissionLabel="只读"
        permission="view"
        fields={[]}
        records={[]}
        total={0}
        loading={false}
        canCreate={false}
        onCreate={vi.fn()}
      />,
    );

    expect(screen.getByRole("heading", { name: "客户管理表" })).toBeInTheDocument();
    expect(screen.queryByText("从合同事实动态派生，一份合同一行，默认按客户单位分组")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /新增|新建/ })).not.toBeInTheDocument();
  });

  it("omits the standard-management explanatory copy", () => {
    render(
      <BusinessPageHeader
        surfaceKey="contract-management"
        title="标准管理表"
        tableId="standards"
        permissionLabel="管理"
        permission="manage"
        fields={[]}
        records={[]}
        total={0}
        loading={false}
        canCreate={false}
        onCreate={vi.fn()}
      />,
    );

    expect(screen.getByRole("heading", { name: "标准管理表" })).toBeInTheDocument();
    expect(
      screen.queryByText("按标准汇总参编名单与合同事实，一个标准与一个单位仅显示一行"),
    ).not.toBeInTheDocument();
  });
});
