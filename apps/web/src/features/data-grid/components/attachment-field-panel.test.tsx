import "@testing-library/jest-dom/vitest";

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AttachmentDto, FieldDefinition, TableRecordDto } from "@internal-multitable/shared";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AttachmentFieldPanel } from "./attachment-field-panel";

const api = vi.hoisted(() => ({
  download: vi.fn(),
  preview: vi.fn(),
  remove: vi.fn(),
  reorder: vi.fn(),
  upload: vi.fn(),
}));

vi.mock("antd", async (importOriginal) => {
  const actual = await importOriginal<typeof import("antd")>();
  return {
    ...actual,
    Popconfirm: ({ children, onConfirm }: { children: ReactNode; onConfirm?(): void }) => (
      <span onClick={() => onConfirm?.()}>{children}</span>
    ),
  };
});

vi.mock("../../../services/api-client", () => ({
  ApiClientError: class ApiClientError extends Error {
    code = "TEST";
  },
  attachmentsApi: api,
}));

const field: FieldDefinition = {
  id: "derived-attachment",
  tableId: "customer-management",
  name: "附件",
  fieldType: "attachment",
  position: 0,
  required: false,
  readonly: true,
  uniqueValue: false,
  config: { multiple: true, maxFiles: 20, sourceFieldId: "source-attachment" },
  isPrimary: false,
  options: [],
  createdAt: "2026-08-18T00:00:00.000Z",
  updatedAt: "2026-08-18T00:00:00.000Z",
};

const attachment: AttachmentDto = {
  id: "attachment-1",
  name: "grid-attachment-test.txt",
  mimeType: "text/plain",
  size: 12,
  position: 0,
  createdAt: "2026-08-18T00:00:00.000Z",
  available: true,
};

function record(values: AttachmentDto[] = []): TableRecordDto {
  return {
    id: "contract-1",
    tableId: "customer-management",
    data: { [field.id]: values as never },
    version: 1,
    createdBy: null,
    updatedBy: null,
    createdAt: "2026-08-18T00:00:00.000Z",
    updatedAt: "2026-08-18T00:00:00.000Z",
    sourceContracts: [{ recordId: "contract-1", version: 1 }],
  };
}

function derivedRecord(values: AttachmentDto[] = []): TableRecordDto {
  return {
    ...record(values),
    id: "derived-row-1",
    sourceContracts: [{ recordId: "fact-contract-1", version: 1 }],
  };
}

describe("AttachmentFieldPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.download.mockResolvedValue(undefined);
    api.upload.mockResolvedValue({ version: 2, attachments: { "source-attachment": [attachment] } });
    api.remove.mockResolvedValue({ version: 2, attachments: { "source-attachment": [] } });
  });

  it("opens a real file input and uploads to the source contract attachment field", async () => {
    const onChange = vi.fn();
    const { container } = render(
      <AttachmentFieldPanel
        canEdit
        field={field}
        mode="detail"
        record={record()}
        onChange={onChange}
        onConflict={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: /上传附件/ })).toBeEnabled();
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input).toHaveAttribute("multiple");
    const file = new File(["fixture"], "grid-attachment-test.txt", { type: "text/plain" });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => expect(api.upload).toHaveBeenCalledWith(
      "contract-1",
      "source-attachment",
      1,
      [file],
    ));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(expect.objectContaining({
      version: 2,
      data: expect.objectContaining({ [field.id]: [attachment] }),
    })));
  });

  it("renders compact download and delete actions for edit users", async () => {
    const onChange = vi.fn();
    render(
      <AttachmentFieldPanel
        canEdit
        field={field}
        mode="detail"
        record={record([attachment])}
        onChange={onChange}
        onConflict={vi.fn()}
      />,
    );
    expect(screen.getByText(attachment.name)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: `下载 ${attachment.name}` }));
    await waitFor(() => expect(api.download).toHaveBeenCalledWith(attachment.id));

    fireEvent.click(screen.getByRole("button", { name: `移除 ${attachment.name}` }));
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith(
      "contract-1",
      "source-attachment",
      attachment.id,
      1,
    ));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ version: 2 })));
  });

  it("uploads files independently and keeps successful files when one fails", async () => {
    const onChange = vi.fn();
    api.upload
      .mockRejectedValueOnce(new Error("storage unavailable"))
      .mockResolvedValueOnce({ version: 2, attachments: { "source-attachment": [attachment] } });
    const { container } = render(
      <AttachmentFieldPanel
        canEdit
        field={field}
        mode="detail"
        record={record()}
        onChange={onChange}
        onConflict={vi.fn()}
      />,
    );
    const first = new File(["first"], "first.txt", { type: "text/plain" });
    const second = new File(["second"], "second.txt", { type: "text/plain" });
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [first, second] } });

    await waitFor(() => expect(api.upload).toHaveBeenCalledTimes(2));
    expect(api.upload).toHaveBeenNthCalledWith(1, "contract-1", "source-attachment", 1, [first]);
    expect(api.upload).toHaveBeenNthCalledWith(2, "contract-1", "source-attachment", 1, [second]);
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(expect.objectContaining({
      version: 2,
      data: expect.objectContaining({ [field.id]: [attachment] }),
    })));
    expect(await screen.findByText(/first\.txt: storage unavailable/)).toBeInTheDocument();
  });

  it("rejects a file over 100 MB before calling the upload API", async () => {
    const { container } = render(
      <AttachmentFieldPanel
        canEdit
        field={field}
        mode="detail"
        record={record()}
        onChange={vi.fn()}
        onConflict={vi.fn()}
      />,
    );
    const file = new File(["fixture"], "too-large.bin", { type: "application/octet-stream" });
    Object.defineProperty(file, "size", { configurable: true, value: 100 * 1024 * 1024 + 1 });
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [file] } });

    await waitFor(() => expect(screen.getByText(/文件超过 100 MB/)).toBeInTheDocument());
    expect(api.upload).not.toHaveBeenCalled();
  });

  it("routes derived attachment mutations to the single source contract", async () => {
    const { container } = render(
      <AttachmentFieldPanel
        canEdit
        field={field}
        mode="detail"
        record={derivedRecord()}
        onChange={vi.fn()}
        onConflict={vi.fn()}
      />,
    );
    const file = new File(["fixture"], "derived.txt", { type: "text/plain" });
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [file] } });

    await waitFor(() => expect(api.upload).toHaveBeenCalledWith(
      "fact-contract-1",
      "source-attachment",
      1,
      [file],
    ));
  });

  it("allows view users to download but not upload or delete", () => {
    render(
      <AttachmentFieldPanel
        canEdit={false}
        field={field}
        mode="detail"
        record={record([attachment])}
        onChange={vi.fn()}
        onConflict={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: /上传附件/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: `下载 ${attachment.name}` })).toBeEnabled();
    expect(screen.getByRole("button", { name: `移除 ${attachment.name}` })).toBeDisabled();
  });
});
