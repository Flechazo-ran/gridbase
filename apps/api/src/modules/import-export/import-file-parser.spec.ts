import ExcelJS from "exceljs";
import iconv from "iconv-lite";

import type { ImportSession } from "./import-export.types";
import {
  MAX_IMPORT_CELL_CHARACTERS,
  MAX_IMPORT_COLUMNS,
  MAX_IMPORT_ROWS,
  MAX_XLSX_ENTRY_BYTES,
} from "./import-export.constants";
import { ImportFileParser } from "./import-file-parser";

async function xlsxBuffer(configure: (workbook: ExcelJS.Workbook) => void): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  configure(workbook);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function replaceZipEntryName(buffer: Buffer, source: string, replacement: string): Buffer {
  expect(Buffer.byteLength(replacement)).toBe(Buffer.byteLength(source));
  const mutated = Buffer.from(buffer);
  const sourceBytes = Buffer.from(source);
  const replacementBytes = Buffer.from(replacement);
  let offset = 0;
  let replacements = 0;
  while ((offset = mutated.indexOf(sourceBytes, offset)) >= 0) {
    replacementBytes.copy(mutated, offset);
    offset += replacementBytes.length;
    replacements += 1;
  }
  expect(replacements).toBeGreaterThan(0);
  return mutated;
}

function setFirstCentralEntryUncompressedSize(buffer: Buffer, size: number): Buffer {
  const mutated = Buffer.from(buffer);
  const signature = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
  const offset = mutated.indexOf(signature);
  expect(offset).toBeGreaterThanOrEqual(0);
  mutated.writeUInt32LE(size, offset + 24);
  return mutated;
}

function session(fileType: "xlsx" | "csv"): ImportSession {
  return {
    id: "session",
    ownerUserId: "user",
    tableId: "table",
    originalFilename: `input.${fileType}`,
    fileType,
    mimeType: null,
    size: 1,
    sha256: "hash",
    storagePath: "/tmp/unused",
    createdAt: new Date(),
    expiresAt: new Date(Date.now() + 60_000),
    lastValidationHash: null,
  };
}

describe("ImportFileParser", () => {
  const parser = new ImportFileParser();

  it("parses UTF-8 BOM CSV with quoted comma, newline, and escaped quote", async () => {
    const csv = Buffer.from('\ufeff名称,备注\r\n"测试,一","第一行\n第二行"\r\n"测试""二",完成\r\n');
    const result = await parser.parse(session("csv"), csv);

    expect(result.detectedEncoding).toBe("utf-8");
    expect(result.detectedDelimiter).toBe("comma");
    expect(result.sheets[0]?.rows[1]?.[0]?.value).toBe("测试,一");
    expect(result.sheets[0]?.rows[1]?.[1]?.value).toBe("第一行\n第二行");
    expect(result.sheets[0]?.rows[2]?.[0]?.value).toBe('测试"二');
  });

  it("detects and parses GB18030 semicolon CSV", async () => {
    const csv = iconv.encode("名称;数量\r\n测试;12\r\n", "gb18030");
    const result = await parser.parse(session("csv"), csv);

    expect(result.detectedEncoding).toBe("gb18030");
    expect(result.detectedDelimiter).toBe("semicolon");
    expect(result.sheets[0]?.rows[1]?.[0]?.value).toBe("测试");
  });

  it("preserves XLSX types and marks formula and merged cells without executing them", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("导入");
    sheet.addRow(["名称", "数量", "有效", "计算"]);
    sheet.addRow(["记录", 12.5, true, { formula: "B2*2", result: 25 }]);
    sheet.mergeCells("A3:B3");
    sheet.getCell("A3").value = "合并";
    sheet.getCell("D3").value = { sharedFormula: "D2", result: 30 };
    const buffer = await workbook.xlsx.writeBuffer();

    const result = await parser.parse(session("xlsx"), new Uint8Array(buffer));
    expect(result.sheets[0]?.name).toBe("导入");
    expect(result.sheets[0]?.rows[1]?.[1]?.value).toBe(12.5);
    expect(result.sheets[0]?.rows[1]?.[2]?.value).toBe(true);
    expect(result.sheets[0]?.rows[1]?.[3]?.formula).toBe(true);
    expect(result.sheets[0]?.rows[2]?.[0]?.merged).toBe(true);
    expect(result.sheets[0]?.rows[2]?.[3]?.formula).toBe(true);
  });

  it("rejects a fake XLSX ZIP", async () => {
    await expect(parser.parse(session("xlsx"), Buffer.from("PKnot-an-xlsx")))
      .rejects.toMatchObject({ response: { code: "IMPORT_ARCHIVE_INVALID" } });
  });

  it("parses multiple XLSX sheets with dates and rich text", async () => {
    const buffer = await xlsxBuffer((workbook) => {
      const first = workbook.addWorksheet("First");
      first.addRow(["日期", "说明"]);
      first.addRow([new Date("2026-08-10T00:00:00.000Z"), {
        richText: [{ text: "rich" }, { text: " text" }],
      }]);
      workbook.addWorksheet("Second").addRow(["名称", "记录"]);
    });

    const result = await parser.parse(session("xlsx"), buffer);
    expect(result.sheets.map((sheet) => sheet.name)).toEqual(["First", "Second"]);
    expect(result.sheets[0]?.rows[1]?.[0]?.value).toBeInstanceOf(Date);
    expect(result.sheets[0]?.rows[1]?.[1]?.value).toBe("rich text");
  });

  it("rejects XLSX row, column, and cell limits", async () => {
    const rows = await xlsxBuffer((workbook) => {
      const sheet = workbook.addWorksheet("Rows");
      sheet.getRow(MAX_IMPORT_ROWS + 101).getCell(1).value = "too many";
    });
    const columns = await xlsxBuffer((workbook) => {
      const sheet = workbook.addWorksheet("Columns");
      sheet.getRow(1).getCell(MAX_IMPORT_COLUMNS + 1).value = "too many";
    });
    const cell = await xlsxBuffer((workbook) => {
      workbook.addWorksheet("Cell").getCell(1, 1).value = "x".repeat(MAX_IMPORT_CELL_CHARACTERS + 1);
    });

    await expect(parser.parse(session("xlsx"), rows))
      .rejects.toMatchObject({ response: { code: "IMPORT_ROW_LIMIT_EXCEEDED" } });
    await expect(parser.parse(session("xlsx"), columns))
      .rejects.toMatchObject({ response: { code: "IMPORT_COLUMN_LIMIT_EXCEEDED" } });
    await expect(parser.parse(session("xlsx"), cell))
      .rejects.toMatchObject({ response: { code: "IMPORT_CELL_TOO_LARGE" } });
  });

  it("rejects ZIP traversal and oversized entry metadata before ExcelJS", async () => {
    const valid = await xlsxBuffer((workbook) => {
      workbook.addWorksheet("Data").addRow(["名称", "记录"]);
    });
    const traversal = replaceZipEntryName(valid, "[Content_Types].xml", "../../evil-file.xml");
    const oversized = setFirstCentralEntryUncompressedSize(valid, MAX_XLSX_ENTRY_BYTES + 1);

    await expect(parser.parse(session("xlsx"), traversal))
      .rejects.toMatchObject({ response: { code: "IMPORT_ARCHIVE_INVALID" } });
    await expect(parser.parse(session("xlsx"), oversized))
      .rejects.toMatchObject({ response: { code: "IMPORT_ARCHIVE_TOO_LARGE" } });
  });

  it("rejects CSV row, column, cell, and encoding limits", async () => {
    const tooManyRows = Buffer.from(Array.from(
      { length: MAX_IMPORT_ROWS + 101 },
      (_, index) => `row-${index}`,
    ).join("\n"));
    const tooManyColumns = Buffer.from(Array.from(
      { length: MAX_IMPORT_COLUMNS + 1 },
      (_, index) => `column-${index}`,
    ).join(","));
    const tooLargeCell = Buffer.from("x".repeat(MAX_IMPORT_CELL_CHARACTERS + 1));
    const invalidUtf8 = Buffer.from([0xc3, 0x28]);

    await expect(parser.parse(session("csv"), tooManyRows, { delimiter: "comma" }))
      .rejects.toMatchObject({ response: { code: "IMPORT_ROW_LIMIT_EXCEEDED" } });
    await expect(parser.parse(session("csv"), tooManyColumns, { delimiter: "comma" }))
      .rejects.toMatchObject({ response: { code: "IMPORT_COLUMN_LIMIT_EXCEEDED" } });
    await expect(parser.parse(session("csv"), tooLargeCell, { delimiter: "comma" }))
      .rejects.toMatchObject({ response: { code: "IMPORT_CELL_TOO_LARGE" } });
    await expect(parser.parse(session("csv"), invalidUtf8, { encoding: "utf-8" }))
      .rejects.toMatchObject({ response: { code: "IMPORT_ENCODING_ERROR" } });
  });
});
