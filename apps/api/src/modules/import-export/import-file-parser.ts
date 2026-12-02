import { HttpStatus, Injectable } from "@nestjs/common";
import { parseString } from "@fast-csv/parse";
import ExcelJS from "exceljs";
import iconv from "iconv-lite";
import yauzl from "yauzl";

import type {
  DetectedImportDelimiter,
  DetectedImportEncoding,
  ImportDelimiter,
  ImportEncoding,
} from "@internal-multitable/shared";

import { ApiException } from "../../common/api.exception";
import {
  MAX_IMPORT_CELL_CHARACTERS,
  MAX_IMPORT_CELLS,
  MAX_IMPORT_COLUMNS,
  MAX_IMPORT_ROWS,
  MAX_IMPORT_SHEETS,
  MAX_XLSX_ENTRIES,
  MAX_XLSX_ENTRY_BYTES,
  MAX_XLSX_UNCOMPRESSED_BYTES,
} from "./import-export.constants";
import type {
  ImportSession,
  ParsedImportCell,
  ParsedImportFile,
  ParsedImportSheet,
} from "./import-export.types";

const EMPTY_CELL: ParsedImportCell = {
  value: null,
  formula: false,
  merged: false,
  error: false,
};

function error(code: string, message: string, details: Record<string, unknown> = {}): ApiException {
  return new ApiException(HttpStatus.BAD_REQUEST, code, message, details);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

@Injectable()
export class ImportFileParser {
  async parse(
    session: ImportSession,
    buffer: Uint8Array,
    options: { encoding?: ImportEncoding; delimiter?: ImportDelimiter } = {},
  ): Promise<ParsedImportFile> {
    return session.fileType === "xlsx"
      ? this.parseXlsx(buffer)
      : this.parseCsv(buffer, options.encoding ?? "auto", options.delimiter ?? "auto");
  }

  private async parseXlsx(buffer: Uint8Array): Promise<ParsedImportFile> {
    const safeBuffer = Buffer.from(buffer);
    await this.preflightXlsx(safeBuffer);
    const workbook = new ExcelJS.Workbook();
    try {
      await workbook.xlsx.load(safeBuffer as never);
    } catch {
      throw error("IMPORT_FILE_INVALID", "XLSX 文件无法解析");
    }
    if (workbook.worksheets.length === 0) {
      throw error("IMPORT_FILE_INVALID", "XLSX 文件不包含工作表");
    }
    if (workbook.worksheets.length > MAX_IMPORT_SHEETS) {
      throw error("IMPORT_FILE_TOO_COMPLEX", `XLSX 工作表数量不能超过 ${MAX_IMPORT_SHEETS}`);
    }

    const sheets = workbook.worksheets.map((worksheet) => {
      // The "actual" counts only include non-empty rows/columns and let sparse
      // cells beyond the hard limits evade validation.
      const rowCount = worksheet.rowCount;
      const columnCount = worksheet.columnCount;
      this.assertDimensions(rowCount, columnCount);
      const rows: ParsedImportCell[][] = [];
      for (let rowNumber = 1; rowNumber <= rowCount; rowNumber += 1) {
        const row = worksheet.getRow(rowNumber);
        const values: ParsedImportCell[] = [];
        for (let column = 1; column <= columnCount; column += 1) {
          values.push(this.xlsxCell(row.getCell(column)));
        }
        rows.push(values);
      }
      return {
        name: worksheet.name,
        state: worksheet.state === "veryHidden"
          ? "veryHidden"
          : worksheet.state === "hidden" ? "hidden" : "visible",
        rowCount,
        columnCount,
        rows,
      } satisfies ParsedImportSheet;
    });
    this.assertTotalCells(sheets);
    return {
      fileType: "xlsx",
      sheets,
      detectedEncoding: null,
      detectedDelimiter: null,
    };
  }

  private async parseCsv(
    buffer: Uint8Array,
    requestedEncoding: ImportEncoding,
    requestedDelimiter: ImportDelimiter,
  ): Promise<ParsedImportFile> {
    const decoded = this.decodeCsv(Buffer.from(buffer), requestedEncoding);
    const delimiter = requestedDelimiter === "auto"
      ? await this.detectDelimiter(decoded.text)
      : requestedDelimiter;
    const rows = await this.parseCsvRows(decoded.text, this.delimiterCharacter(delimiter));
    const columnCount = rows.reduce((maximum, row) => Math.max(maximum, row.length), 0);
    this.assertDimensions(rows.length, columnCount);
    const normalizedRows = rows.map((row) => {
      const values: ParsedImportCell[] = [];
      for (let index = 0; index < columnCount; index += 1) {
        const value = row[index] ?? "";
        this.assertCellSize(value);
        values.push({ value, formula: false, merged: false, error: false });
      }
      return values;
    });
    const sheet = {
      name: "CSV",
      state: "visible" as const,
      rowCount: normalizedRows.length,
      columnCount,
      rows: normalizedRows,
    };
    this.assertTotalCells([sheet]);
    return {
      fileType: "csv",
      sheets: [sheet],
      detectedEncoding: decoded.encoding,
      detectedDelimiter: delimiter,
    };
  }

  private xlsxCell(cell: ExcelJS.Cell): ParsedImportCell {
    const value = cell.value;
    if (value === null || value === undefined) return { ...EMPTY_CELL, merged: cell.isMerged };
    if (value instanceof Date) {
      return { value, formula: false, merged: cell.isMerged, error: false };
    }
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      if (typeof value === "string") this.assertCellSize(value);
      return { value, formula: false, merged: cell.isMerged, error: false };
    }
    if (
      cell.type === ExcelJS.ValueType.Formula
      || (isObject(value) && ("formula" in value || "sharedFormula" in value))
    ) {
      return { value: null, formula: true, merged: cell.isMerged, error: false };
    }
    if (isObject(value) && "error" in value) {
      return { value: null, formula: false, merged: cell.isMerged, error: true };
    }
    if (isObject(value) && Array.isArray(value.richText)) {
      const text = value.richText
        .map((part) => isObject(part) && typeof part.text === "string" ? part.text : "")
        .join("");
      this.assertCellSize(text);
      return { value: text, formula: false, merged: cell.isMerged, error: false };
    }
    if (isObject(value) && typeof value.text === "string") {
      this.assertCellSize(value.text);
      return { value: value.text, formula: false, merged: cell.isMerged, error: false };
    }
    const text = String(cell.text ?? "");
    this.assertCellSize(text);
    return { value: text, formula: false, merged: cell.isMerged, error: false };
  }

  private decodeCsv(
    buffer: Buffer,
    requested: ImportEncoding,
  ): { text: string; encoding: DetectedImportEncoding } {
    const hasUtf8Bom = buffer.length >= 3
      && buffer[0] === 0xef
      && buffer[1] === 0xbb
      && buffer[2] === 0xbf;
    const decodeUtf8 = (): string => {
      try {
        return new TextDecoder("utf-8", { fatal: true }).decode(hasUtf8Bom ? buffer.subarray(3) : buffer);
      } catch {
        throw error("IMPORT_ENCODING_ERROR", "CSV 不是有效的 UTF-8 文本");
      }
    };
    if (requested === "utf-8" || (requested === "auto" && hasUtf8Bom)) {
      return { text: decodeUtf8(), encoding: "utf-8" };
    }
    if (requested === "auto") {
      try {
        return {
          text: new TextDecoder("utf-8", { fatal: true }).decode(buffer),
          encoding: "utf-8",
        };
      } catch {
        return { text: this.decodeGb18030(buffer), encoding: "gb18030" };
      }
    }
    return { text: this.decodeGb18030(buffer), encoding: "gb18030" };
  }

  private decodeGb18030(buffer: Buffer): string {
    const text = iconv.decode(buffer, "gb18030");
    const roundTrip = iconv.encode(text, "gb18030");
    if (!roundTrip.equals(buffer)) {
      throw error("IMPORT_ENCODING_ERROR", "CSV 不是有效的 GB18030 文本");
    }
    return text;
  }

  private async detectDelimiter(text: string): Promise<DetectedImportDelimiter> {
    const candidates = ["comma", "tab", "semicolon"] as const;
    const scored = await Promise.all(candidates.map(async (candidate) => {
      try {
        const rows = (await this.parseCsvRows(text, this.delimiterCharacter(candidate)))
          .filter((row) => row.some((value) => value.trim() !== ""))
          .slice(0, 30);
        const widths = rows.map((row) => row.length);
        const commonWidth = widths.length === 0 ? 0 : Math.max(...widths);
        const consistent = widths.filter((width) => width === commonWidth).length;
        return { candidate, score: commonWidth > 1 ? commonWidth * 100 + consistent : consistent };
      } catch {
        return { candidate, score: -1 };
      }
    }));
    scored.sort((left, right) => right.score - left.score);
    return scored[0]?.candidate ?? "comma";
  }

  private parseCsvRows(text: string, delimiter: string): Promise<string[][]> {
    return new Promise((resolve, reject) => {
      const rows: string[][] = [];
      const parser = parseString<string[], string[]>(text, {
        delimiter,
        headers: false,
        ignoreEmpty: false,
        trim: false,
      });
      parser.on("error", (parseError) => reject(
        parseError instanceof ApiException
          ? parseError
          : error("IMPORT_FILE_INVALID", "CSV 文件无法解析"),
      ));
      parser.on("data", (row: string[]) => {
        rows.push(row);
        if (rows.length > MAX_IMPORT_ROWS + 100) {
          parser.destroy(error("IMPORT_ROW_LIMIT_EXCEEDED", `导入数据行不能超过 ${MAX_IMPORT_ROWS}`));
        }
      });
      parser.on("end", () => resolve(rows));
    });
  }

  private delimiterCharacter(delimiter: DetectedImportDelimiter): string {
    if (delimiter === "tab") return "\t";
    if (delimiter === "semicolon") return ";";
    return ",";
  }

  private assertDimensions(rowCount: number, columnCount: number): void {
    if (rowCount > MAX_IMPORT_ROWS + 100) {
      throw error("IMPORT_ROW_LIMIT_EXCEEDED", `导入数据行不能超过 ${MAX_IMPORT_ROWS}`);
    }
    if (columnCount > MAX_IMPORT_COLUMNS) {
      throw error("IMPORT_COLUMN_LIMIT_EXCEEDED", `导入列数不能超过 ${MAX_IMPORT_COLUMNS}`);
    }
  }

  private assertTotalCells(sheets: ParsedImportSheet[]): void {
    const total = sheets.reduce((sum, sheet) => sum + sheet.rowCount * sheet.columnCount, 0);
    if (total > MAX_IMPORT_CELLS) {
      throw error("IMPORT_FILE_TOO_COMPLEX", `导入文件单次解析不能超过 ${MAX_IMPORT_CELLS} 个单元格`);
    }
  }

  private assertCellSize(value: string): void {
    if (value.length > MAX_IMPORT_CELL_CHARACTERS) {
      throw error("IMPORT_CELL_TOO_LARGE", `单元格文本不能超过 ${MAX_IMPORT_CELL_CHARACTERS} 个字符`);
    }
  }

  private preflightXlsx(buffer: Buffer): Promise<void> {
    return new Promise((resolve, reject) => {
      yauzl.fromBuffer(buffer, { lazyEntries: true, validateEntrySizes: true }, (openError, zipfile) => {
        if (openError || !zipfile) {
          reject(error("IMPORT_ARCHIVE_INVALID", "XLSX ZIP 容器不合法"));
          return;
        }
        let entryCount = 0;
        let totalBytes = 0;
        const fail = (exception: ApiException): void => {
          zipfile.close();
          reject(exception);
        };
        zipfile.on("error", () => fail(error("IMPORT_ARCHIVE_INVALID", "XLSX ZIP 容器不合法")));
        zipfile.on("entry", (entry: yauzl.Entry) => {
          entryCount += 1;
          totalBytes += entry.uncompressedSize;
          const segments = entry.fileName.split(/[\\/]/);
          if (
            entry.fileName.startsWith("/")
            || /^[a-zA-Z]:/.test(entry.fileName)
            || entry.fileName.includes("\\")
            || segments.includes("..")
          ) {
            fail(error("IMPORT_ARCHIVE_INVALID", "XLSX ZIP 包含不安全路径"));
            return;
          }
          if (
            entryCount > MAX_XLSX_ENTRIES
            || entry.uncompressedSize > MAX_XLSX_ENTRY_BYTES
            || totalBytes > MAX_XLSX_UNCOMPRESSED_BYTES
          ) {
            fail(error("IMPORT_ARCHIVE_TOO_LARGE", "XLSX ZIP 解压规模超过安全限制"));
            return;
          }
          zipfile.readEntry();
        });
        zipfile.on("end", resolve);
        zipfile.readEntry();
      });
    });
  }
}
