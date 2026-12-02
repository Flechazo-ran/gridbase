import "@testing-library/jest-dom/vitest";

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { FieldDefinition, ImportSessionPreview } from "@internal-multitable/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ExportDialog, ImportWizard } from "./import-export-dialogs";

const api = vi.hoisted(() => ({
  preview: vi.fn(),
  validate: vi.fn(),
  commit: vi.fn(),
  cancel: vi.fn(),
  export: vi.fn(),
}));

vi.mock("../../../services/api-client", () => ({
  ApiClientError: class ApiClientError extends Error {},
  importExportApi: api,
}));

function field(id: string, name: string, fieldType: FieldDefinition["fieldType"], readonly = false): FieldDefinition {
  return {
    id,
    tableId: "table-a",
    name,
    fieldType,
    position: 0,
    required: false,
    readonly,
    uniqueValue: false,
    config: {},
    isPrimary: false,
    options: [],
    createdAt: "2026-08-10T00:00:00.000Z",
    updatedAt: "2026-08-10T00:00:00.000Z",
  };
}

const fields = [
  field("field-name", "名称", "text"),
  field("field-number", "数量", "number"),
  field("field-formula", "计算", "formula", true),
];

const preview: ImportSessionPreview = {
  importSessionId: "session-a",
  file: { originalFilename: "data.csv", fileType: "csv", size: 32, sha256: "hash" },
  sheets: [{ name: "CSV", rowCount: 2, columnCount: 3, state: "visible" }],
  selectedSheet: "CSV",
  suggestedHeaderRow: 1,
  detectedEncoding: "utf-8",
  detectedDelimiter: "comma",
  previewRows: [["名称", "数量", "计算"], ["A", "10", "20"]],
  mappingSuggestions: [
    { sourceColumnIndex: 0, header: "名称", targetFieldId: "field-name" },
    { sourceColumnIndex: 1, header: "数量", targetFieldId: "field-number" },
  ],
  expiresAt: "2026-08-10T01:00:00.000Z",
};

describe("Import/Export dialogs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.preview.mockResolvedValue(preview);
    api.validate.mockResolvedValue({
      rowCount: 1,
      blankRows: 0,
      dataRows: 1,
      validRows: 1,
      errorRows: 0,
      errorCount: 0,
      warningsCount: 0,
      canCommit: true,
      sampleNormalizedRows: [],
      errors: [],
      errorsTruncated: false,
      validationHash: "validation-hash",
    });
    api.commit.mockResolvedValue({ importSessionId: "session-a", createdCount: 1 });
    api.cancel.mockResolvedValue(undefined);
    api.export.mockResolvedValue({ blob: new Blob(["file"]), filename: "export.csv" });
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn(() => "blob:test") });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
  });

  it("previews, auto-maps writable fields, validates, and commits", async () => {
    const onImported = vi.fn().mockResolvedValue(undefined);
    render(
      <ImportWizard open tableId="table-a" fields={fields} onClose={vi.fn()} onImported={onImported} />,
    );
    const input = document.querySelector('input[type="file"]');
    expect(input).not.toBeNull();
    const file = new File(["名称,数量\nA,10\n"], "data.csv", { type: "text/csv" });
    fireEvent.change(input!, { target: { files: [file] } });
    fireEvent.click(screen.getByRole("button", { name: "读取文件" }));

    expect(await screen.findByRole("columnheader", { name: "Header" })).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole("combobox", { name: "来源列 3 目标字段" }));
    expect(screen.getByText("计算（不可导入）")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "校验数据" }));
    await waitFor(() => expect(api.validate).toHaveBeenCalledWith(
      "table-a",
      "session-a",
      expect.objectContaining({
        mappings: [
          { sourceColumnIndex: 0, targetFieldId: "field-name" },
          { sourceColumnIndex: 1, targetFieldId: "field-number" },
        ],
      }),
    ));
    expect(await screen.findByText("数据校验通过")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /确认导入 1 条/ }));
    expect(await screen.findByText("导入只会新增记录，不会更新已有记录。")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "确认导入" }));
    expect(await screen.findByText("已导入 1 条记录")).toBeInTheDocument();
    expect(onImported).toHaveBeenCalled();
  });

  it("keeps commit disabled when validation reports errors", async () => {
    api.validate.mockResolvedValueOnce({
      rowCount: 1,
      blankRows: 0,
      dataRows: 1,
      validRows: 0,
      errorRows: 1,
      errorCount: 1,
      warningsCount: 0,
      canCommit: false,
      sampleNormalizedRows: [],
      errors: [{ rowNumber: 2, sourceColumnIndex: 1, header: "数量", targetFieldId: "field-number", targetFieldName: "数量", code: "FIELD_VALIDATION_ERROR", message: "不是有效数字" }],
      errorsTruncated: false,
      validationHash: null,
    });
    render(
      <ImportWizard open tableId="table-a" fields={fields} onClose={vi.fn()} onImported={vi.fn()} />,
    );
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File(["x"], "data.csv")] },
    });
    fireEvent.click(screen.getByRole("button", { name: "读取文件" }));
    await screen.findByRole("columnheader", { name: "Header" });
    fireEvent.click(screen.getByRole("button", { name: "校验数据" }));
    expect(await screen.findByText("不是有效数字")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /确认导入 0 条/ })).toBeDisabled();
  });

  it("reparses CSV with explicit encoding and delimiter and cancels the prior session", async () => {
    const onClose = vi.fn();
    render(
      <ImportWizard open tableId="table-a" fields={fields} onClose={onClose} onImported={vi.fn()} />,
    );
    const input = document.querySelector('input[type="file"]')!;
    expect(input).toHaveAttribute("accept", ".xlsx,.csv");
    fireEvent.change(input, {
      target: { files: [new File(["名称;数量\nA;10\n"], "data.csv")] },
    });
    fireEvent.click(screen.getByRole("button", { name: "读取文件" }));
    await screen.findByRole("columnheader", { name: "Header" });

    fireEvent.mouseDown(screen.getByRole("combobox", { name: "CSV 编码" }));
    fireEvent.click(await screen.findByText("GB18030", { exact: true }));
    await waitFor(() => expect(screen.getByRole("combobox", { name: "CSV 分隔符" })).toBeInTheDocument());
    fireEvent.mouseDown(screen.getByRole("combobox", { name: "CSV 分隔符" }));
    fireEvent.click(await screen.findByText("分号", { exact: true }));
    fireEvent.click(screen.getByRole("button", { name: "重新解析" }));
    await waitFor(() => expect(api.preview).toHaveBeenLastCalledWith(
      "table-a",
      expect.any(File),
      { encoding: "gb18030", delimiter: "semicolon", sheetName: undefined },
    ));
    expect(api.cancel).toHaveBeenCalledWith("table-a", "session-a");

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalled();
    expect(api.cancel).toHaveBeenCalledWith("table-a", "session-a");
  });

  it("cancels the import session before choosing another file", async () => {
    render(
      <ImportWizard open tableId="table-a" fields={fields} onClose={vi.fn()} onImported={vi.fn()} />,
    );
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File(["名称\nA\n"], "data.csv", { type: "text/csv" })] },
    });
    fireEvent.click(screen.getByRole("button", { name: "读取文件" }));
    await screen.findByRole("columnheader", { name: "Header" });

    fireEvent.click(screen.getByRole("button", { name: "重新选择" }));

    await waitFor(() => expect(api.cancel).toHaveBeenCalledWith("table-a", "session-a"));
    expect(await screen.findByRole("button", { name: /选择 XLSX 或 CSV/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "读取文件" })).toBeDisabled();
    expect(screen.queryByText("data.csv")).not.toBeInTheDocument();
  });

  it("renders XLSX sheet choices and disables computed mapping targets", async () => {
    const xlsxPreview: ImportSessionPreview = {
      ...preview,
      file: { ...preview.file, originalFilename: "data.xlsx", fileType: "xlsx" },
      sheets: [
        { name: "数据", rowCount: 2, columnCount: 3, state: "visible" },
        { name: "归档", rowCount: 2, columnCount: 3, state: "hidden" },
      ],
      selectedSheet: "数据",
      detectedEncoding: null,
      detectedDelimiter: null,
    };
    api.preview.mockResolvedValueOnce(xlsxPreview);
    render(
      <ImportWizard open tableId="table-a" fields={fields} onClose={vi.fn()} onImported={vi.fn()} />,
    );
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File(["PK"], "data.xlsx")] },
    });
    fireEvent.click(screen.getByRole("button", { name: "读取文件" }));
    await screen.findByRole("columnheader", { name: "Header" });

    fireEvent.mouseDown(screen.getByRole("combobox", { name: "来源列 3 目标字段" }));
    expect(await screen.findByText("计算（不可导入）")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("combobox", { name: "来源列 3 目标字段" }), { key: "Escape" });

    const sheetSelect = screen.getByRole("combobox", { name: "工作表" });
    fireEvent.mouseDown(sheetSelect);
    expect(await screen.findByRole("option", { name: "归档（隐藏）" })).toBeInTheDocument();
  });

  it("submits current visible fields and transient query for export", async () => {
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    render(
      <ExportDialog
        open
        tableId="table-a"
        total={12}
        currentViewId="view-a"
        query={{ search: "A", filters: [] }}
        visibleFields={fields.slice(0, 2)}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("radio", { name: "CSV (.csv)" }));
    fireEvent.click(screen.getByRole("button", { name: /导\s*出/ }));
    await waitFor(() => expect(api.export).toHaveBeenCalledWith("table-a", {
      format: "csv",
      scope: "current_view",
      viewId: "view-a",
      query: { search: "A", filters: [] },
      fieldIds: ["field-name", "field-number"],
    }));
    expect(anchorClick).toHaveBeenCalled();
  });
});
