import "@testing-library/jest-dom/vitest";

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { FieldDefinition, TableRecordDto } from "@internal-multitable/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ParticipantImportWorkflow } from "./participant-import-workflow";

const api = vi.hoisted(() => ({ fields: vi.fn(), records: vi.fn(), standard: vi.fn(), preview: vi.fn(), commit: vi.fn() }));

vi.mock("../../../services/api-client", () => ({
  fieldsApi: { list: api.fields },
  recordsApi: { list: api.records },
  participantImportApi: { standard: api.standard, preview: api.preview, commit: api.commit },
}));

const field: FieldDefinition = {
  id: "standard-name", tableId: "standards", name: "标准名称", fieldType: "text", position: 0,
  required: false, readonly: false, uniqueValue: false, config: {}, isPrimary: true, options: [],
  createdAt: "2026-08-21T00:00:00.000Z", updatedAt: "2026-08-21T00:00:00.000Z",
};
const record: TableRecordDto = {
  id: "standard-1", tableId: "standards", data: { "standard-name": "测试标准" }, version: 1,
  createdBy: "admin", updatedBy: "admin", createdAt: "2026-08-21T00:00:00.000Z", updatedAt: "2026-08-21T00:00:00.000Z",
};
const standard = {
  standardId: "standard-1", standardName: "测试标准", standardCode: null, participantUnitCount: 0,
  currentVersion: 0, listStatus: "NOT_IMPORTED" as const, currentVersionImportedAt: null, currentVersionImportedBy: null,
};

describe("ParticipantImportWorkflow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.fields.mockResolvedValue([field]);
    api.records.mockResolvedValue({ items: [record], total: 1, limit: 50, offset: 0 });
    api.standard.mockResolvedValue(standard);
    api.preview.mockResolvedValue({
      standard, parsedCount: 2, newParticipantCount: 2, duplicateInputCount: 1, alreadyParticipantCount: 0,
      changes: { currentCount: 0, nextCount: 2, added: [{ name: "华为技术有限公司", order: 1 }, { name: "北京大学", order: 2 }], removed: [], reordered: [], unchangedCount: 0 },
      items: [
        { originalName: "华为技术有限公司", cleanedName: "华为技术有限公司", status: "NEW_PARTICIPANT", originalOrder: 1 },
        { originalName: "北京大学", cleanedName: "北京大学", status: "NEW_PARTICIPANT", originalOrder: 2 },
        { originalName: "华为技术有限公司", cleanedName: "华为技术有限公司", status: "DUPLICATE_INPUT", originalOrder: null },
      ],
    });
    api.commit.mockResolvedValue({
      historyRecordId: "history-1", standard, parsedCount: 2, participantNames: ["华为技术有限公司", "北京大学"],
      newParticipantCount: 2, addedParticipantCount: 2, duplicateInputCount: 1, alreadyParticipantCount: 0,
      sourceType: "paste", version: 1, removedParticipantCount: 0,
      changes: { currentCount: 0, nextCount: 2, added: [], removed: [], reordered: [], unchangedCount: 0 },
    });
  });

  it("imports an independent standard participant list without exposing customer-unit matching", async () => {
    const onImported = vi.fn().mockResolvedValue(undefined);
    render(<ParticipantImportWorkflow standardTableId="standards" enabled commitEnabled onImported={onImported} />);

    await waitFor(() => expect(api.records).toHaveBeenCalled());
    fireEvent.mouseDown(screen.getByRole("combobox", { name: "选择标准" }));
    fireEvent.click(await screen.findByText("测试标准"));
    fireEvent.change(screen.getByRole("textbox", { name: "参编单位名单" }), { target: { value: "华为技术有限公司、北京大学、华为技术有限公司" } });

    expect(await screen.findByText("已识别 2 个单位")).toBeInTheDocument();
    expect(screen.getAllByText("新增参编单位").length).toBeGreaterThan(0);
    expect(screen.queryByText("对应单位")).not.toBeInTheDocument();
    expect(screen.queryByText("需要确认")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "导入正式参编名单" }));

    await waitFor(() => expect(api.commit).toHaveBeenCalledWith({
      standardId: "standard-1", rawText: "华为技术有限公司、北京大学、华为技术有限公司", sourceType: "paste", expectedCurrentVersion: 0,
    }));
    expect(await screen.findByText("完整名单 V1 已生效：共 2 个参编单位，新增 2，移出 0，批内重复 1")).toBeInTheDocument();
    expect(onImported).toHaveBeenCalledTimes(1);
  });

  it("does not load data when import access is absent", () => {
    render(<ParticipantImportWorkflow standardTableId="standards" enabled={false} commitEnabled={false} onImported={vi.fn()} />);
    expect(screen.getByText("当前账号不能导入参编名单")).toBeInTheDocument();
    expect(api.fields).not.toHaveBeenCalled();
  });
});
