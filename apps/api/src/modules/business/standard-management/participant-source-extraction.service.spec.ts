import { ParticipantSourceExtractionService } from "./participant-source-extraction.service";

const mockExtractRawText = jest.fn();
const mockWorkbookLoad = jest.fn();
const mockEachSheet = jest.fn();
const mockFromBuffer = jest.fn();
const mockRecognize = jest.fn();
const mockTerminate = jest.fn();
const mockCreateWorker = jest.fn();

jest.mock("mammoth", () => ({
  __esModule: true,
  default: { extractRawText: (...args: unknown[]) => mockExtractRawText(...args) },
}));

jest.mock("exceljs", () => ({
  __esModule: true,
  default: {
    Workbook: jest.fn(() => ({
      xlsx: { load: (...args: unknown[]) => mockWorkbookLoad(...args) },
      eachSheet: (callback: unknown) => mockEachSheet(callback),
    })),
  },
}));

jest.mock("file-type", () => ({
  fromBuffer: (...args: unknown[]) => mockFromBuffer(...args),
}));

jest.mock("@tesseract.js-data/chi_sim", () => ({
  __esModule: true,
  default: { code: "mock-code", langPath: "mock-path", gzip: false },
}));

jest.mock("tesseract.js", () => ({
  OEM: { LSTM_ONLY: 1 },
  createWorker: (...args: unknown[]) => mockCreateWorker(...args),
}));

function upload(originalname: string, buffer = Buffer.from("fixture")): Express.Multer.File {
  return {
    fieldname: "file",
    originalname,
    encoding: "7bit",
    mimetype: "application/octet-stream",
    size: buffer.length,
    buffer,
    destination: "",
    filename: "",
    path: "",
    stream: undefined as never,
  };
}

describe("ParticipantSourceExtractionService", () => {
  const service = new ParticipantSourceExtractionService();

  beforeEach(() => {
    jest.clearAllMocks();
    mockCreateWorker.mockResolvedValue({ recognize: mockRecognize, terminate: mockTerminate });
    mockTerminate.mockResolvedValue(undefined);
  });

  it("extracts DOCX text without importing it", async () => {
    mockExtractRawText.mockResolvedValue({ value: " 单位一\n单位二 ", messages: [{ message: "保留格式提示" }] });

    await expect(service.extract(upload("参编名单.docx"))).resolves.toEqual({
      source: "word",
      rawText: "单位一\n单位二",
      confidence: null,
      needsReview: false,
      warnings: ["保留格式提示"],
    });
  });

  it("extracts all non-empty XLSX cells into the shared text pipeline", async () => {
    mockWorkbookLoad.mockResolvedValue(undefined);
    mockEachSheet.mockImplementation((sheetCallback: (sheet: { eachRow: (callback: (row: { values: unknown[] }) => void) => void }) => void) => {
      sheetCallback({
        eachRow(rowCallback) {
          rowCallback({ values: [undefined, "单位一", { text: "单位二" }, ""] });
          rowCallback({ values: [undefined, "单位三"] });
        },
      });
    });

    await expect(service.extract(upload("参编名单.xlsx"))).resolves.toMatchObject({
      source: "excel",
      rawText: "单位一、单位二\n单位三",
      needsReview: false,
    });
  });

  it("runs supported images through local OCR and flags low confidence for review", async () => {
    mockFromBuffer.mockResolvedValue({ mime: "image/png", ext: "png" });
    mockRecognize.mockResolvedValue({ data: { text: "单位一\n单位二", confidence: 72.34 } });

    await expect(service.extract(upload("名单.png"))).resolves.toEqual({
      source: "image",
      rawText: "单位一\n单位二",
      confidence: 72.3,
      needsReview: true,
      warnings: ["OCR 置信度较低，请核对识别文本后再预览导入"],
    });
    expect(mockCreateWorker).toHaveBeenCalledWith("mock-code", 1, expect.objectContaining({ langPath: "mock-path", cacheMethod: "none" }));
    expect(mockTerminate).toHaveBeenCalledTimes(1);
  });

  it("rejects unsupported files and mismatched image content", async () => {
    await expect(service.extract(upload("名单.doc"))).rejects.toMatchObject({
      response: expect.objectContaining({ code: "PARTICIPANT_SOURCE_UNSUPPORTED" }),
    });

    mockFromBuffer.mockResolvedValue({ mime: "application/pdf", ext: "pdf" });
    await expect(service.extract(upload("伪装图片.jpg"))).rejects.toMatchObject({
      response: expect.objectContaining({ code: "PARTICIPANT_IMAGE_INVALID" }),
    });
    expect(mockCreateWorker).not.toHaveBeenCalled();
  });
});
