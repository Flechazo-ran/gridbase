import "@testing-library/jest-dom/vitest";

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { FieldDefinition, TableRecordDto } from "@internal-multitable/shared";
import { describe, expect, it, vi } from "vitest";

import { ApiClientError } from "../../../services/api-client";
import { RecordDrawer } from "./record-drawer";

const field: FieldDefinition = {
  id: "field-name",
  tableId: "table-id",
  name: "名称",
  fieldType: "text",
  position: 0,
  required: true,
  readonly: false,
  uniqueValue: false,
  config: {},
  isPrimary: true,
  options: [],
  createdAt: "2026-08-08T00:00:00.000Z",
  updatedAt: "2026-08-08T00:00:00.000Z",
};

const attachmentField: FieldDefinition = {
  ...field,
  id: "field-attachment",
  name: "附件资料",
  fieldType: "attachment",
  required: false,
  config: { multiple: true, maxFiles: 10 },
  isPrimary: false,
};

const contractContactField: FieldDefinition = {
  ...field,
  id: "field-contract-contact",
  name: "合同联系人",
  isPrimary: false,
};

const contractAmountField: FieldDefinition = {
  ...field,
  id: "field-contract-amount",
  name: "合同金额",
  fieldType: "currency",
  config: { currency: "CNY", precision: 2 },
  isPrimary: false,
};

const receivedAmountField: FieldDefinition = {
  ...contractAmountField,
  id: "field-received-amount",
  name: "累计到账金额",
};

const contractOwnerField: FieldDefinition = {
  ...field,
  id: "field-contract-owner",
  name: "负责人",
  fieldType: "single_select",
  required: false,
  isPrimary: false,
  options: [
    { id: "owner-zhang", fieldId: "field-contract-owner", label: "张三", color: "blue", position: 0, createdAt: "2026-08-08T00:00:00.000Z", isDeleted: false, deletedAt: null },
    { id: "owner-li", fieldId: "field-contract-owner", label: "李四", color: "green", position: 1, createdAt: "2026-08-08T00:00:00.000Z", isDeleted: false, deletedAt: null },
  ],
};

function record(value: string, version = 1): TableRecordDto {
  return {
    id: "record-id",
    tableId: "table-id",
    data: { [field.id]: value },
    version,
    createdBy: null,
    updatedBy: null,
    createdAt: "2026-08-08T00:00:00.000Z",
    updatedAt: "2026-08-08T00:00:00.000Z",
  };
}

function props(overrides: Record<string, unknown> = {}) {
  return {
    open: true,
    mode: "create" as const,
    record: null,
    fields: [field],
    canEdit: true,
    canDelete: false,
    onClose: vi.fn(),
    onCreate: vi.fn(async () => record("新记录")),
    onUpdate: vi.fn(async () => record("已更新", 2)),
    onDelete: vi.fn(async () => undefined),
    onReload: vi.fn(async () => record("服务器最新", 2)),
    ...overrides,
  };
}

describe("RecordDrawer", () => {
  it("validates required fields and submits normalized create data", async () => {
    const input = props();
    render(<RecordDrawer {...input} />);
    fireEvent.click(screen.getByRole("button", { name: /保存/ }));
    expect(await screen.findByText("请填写名称")).toBeInTheDocument();
    expect(input.onCreate).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("名称"), { target: { value: "新记录" } });
    fireEvent.click(screen.getByRole("button", { name: /保存/ }));
    await waitFor(() => expect(input.onCreate).toHaveBeenCalledWith({ [field.id]: "新记录" }));
    expect(input.onClose).toHaveBeenCalled();
  });

  it("rejects blank contract contact while accepting zero contract amount", async () => {
    const input = props({ fields: [contractContactField, contractAmountField] });
    render(<RecordDrawer {...input} />);

    fireEvent.change(screen.getByLabelText("合同联系人"), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: /保存/ }));
    expect(await screen.findByText("请填写合同联系人")).toBeInTheDocument();
    expect(input.onCreate).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("合同联系人"), { target: { value: "张三" } });
    fireEvent.change(screen.getByLabelText("合同金额"), { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: /保存/ }));
    await waitFor(() => expect(input.onCreate).toHaveBeenCalledWith({
      [contractContactField.id]: "张三",
      [contractAmountField.id]: 0,
    }));
  });

  it("rejects a received amount above the contract amount before saving", async () => {
    const input = props({ fields: [contractAmountField, receivedAmountField] });
    render(<RecordDrawer {...input} />);

    fireEvent.change(screen.getByLabelText("合同金额"), { target: { value: "100000" } });
    fireEvent.change(screen.getByLabelText("累计到账金额"), { target: { value: "200000" } });
    fireEvent.click(screen.getByRole("button", { name: /保存/ }));

    expect(await screen.findByText("累计到账金额不能超过合同金额")).toBeInTheDocument();
    expect(input.onCreate).not.toHaveBeenCalled();
  });

  it("submits an optional contract owner as an existing single-select option", async () => {
    const emptyOwner = props({ fields: [contractOwnerField] });
    const { unmount } = render(<RecordDrawer {...emptyOwner} />);
    fireEvent.click(screen.getByRole("button", { name: /保存/ }));
    await waitFor(() => expect(emptyOwner.onCreate).toHaveBeenCalledWith({
      [contractOwnerField.id]: null,
    }));
    unmount();

    const selectedOwner = props({ fields: [contractOwnerField] });
    render(<RecordDrawer {...selectedOwner} />);
    fireEvent.mouseDown(screen.getByLabelText("负责人"));
    fireEvent.click(await screen.findByText("张三"));
    fireEvent.click(screen.getByRole("button", { name: /保存/ }));
    await waitFor(() => expect(selectedOwner.onCreate).toHaveBeenCalledWith({
      [contractOwnerField.id]: "owner-zhang",
    }));
  });

  it("shows a version conflict and reloads the server value without overwriting it", async () => {
    const onUpdate = vi.fn().mockRejectedValue(
      new ApiClientError(409, "RECORD_VERSION_CONFLICT", "版本冲突", {}),
    );
    const input = props({ mode: "detail", record: record("本地旧值"), onUpdate });
    render(<RecordDrawer {...input} />);

    fireEvent.change(screen.getByLabelText("名称"), { target: { value: "本地编辑" } });
    fireEvent.click(screen.getByRole("button", { name: /保存/ }));
    expect(await screen.findByText(/已被其他用户修改/)).toBeInTheDocument();
    expect(input.onReload).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /加载最新/ }));
    await waitFor(() => expect(input.onReload).toHaveBeenCalledWith("record-id"));
    expect(screen.getByLabelText("名称")).toHaveValue("服务器最新");
    expect(screen.queryByText(/已被其他用户修改/)).not.toBeInTheDocument();
  });

  it("shows a recoverable error when reference protection rejects deletion", async () => {
    const onDelete = vi.fn().mockRejectedValue(
      new ApiClientError(409, "RECORD_DELETE_REFERENCED", "该单位仍被合同或参编关系引用，不能删除。", {}),
    );
    const input = props({
      mode: "detail",
      record: record("被引用单位"),
      canDelete: true,
      onDelete,
    });
    render(<RecordDrawer {...input} />);

    fireEvent.click(screen.getByRole("button", { name: /删除/ }));
    fireEvent.click(await screen.findByRole("button", { name: "OK" }));

    expect(await screen.findByText("删除失败")).toBeInTheDocument();
    expect(screen.getByText("该单位仍被合同或参编关系引用，不能删除。")).toBeInTheDocument();
    expect(input.onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /删除/ })).toBeEnabled();
  });

  it("renders a view-only record without write actions", () => {
    render(<RecordDrawer {...props({ mode: "detail", record: record("只读记录"), canEdit: false })} />);
    expect(screen.getByText("只读记录")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /保存/ })).not.toBeInTheDocument();
  });

  it("defers attachment upload until creation and exposes detail actions without generic form writes", () => {
    const create = props({ fields: [field, attachmentField] });
    const { unmount } = render(<RecordDrawer {...create} />);
    expect(screen.getByText("请先创建记录，创建后可上传附件")).toBeInTheDocument();
    expect(document.querySelector('input[type="file"]')).not.toBeInTheDocument();
    unmount();

    const detailRecord = {
      ...record("记录"),
      data: {
        [field.id]: "记录",
        [attachmentField.id]: [{ id: "attachment-1", name: "资料.pdf", mimeType: "application/pdf", size: 1024, position: 0, createdAt: "2026-08-10T00:00:00.000Z", available: true }],
      },
    } as unknown as TableRecordDto;
    render(<RecordDrawer {...props({ mode: "detail", record: detailRecord, fields: [field, attachmentField] })} />);
    expect(screen.getByText("资料.pdf")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /上传附件/ })).toBeEnabled();
    expect(screen.getByRole("button", { name: "下载 资料.pdf" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "移除 资料.pdf" })).toBeEnabled();
  });
});
