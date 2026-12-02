import type {
  DetectedImportDelimiter,
  DetectedImportEncoding,
  ImportFileType,
  RecordData,
} from "@internal-multitable/shared";

import type { RecordField } from "../records/records.repository";

export interface UploadedImportFile {
  originalname: string;
  mimetype?: string;
  size: number;
  buffer: Buffer;
}
export interface ImportSession {
  id: string;
  ownerUserId: string;
  tableId: string;
  originalFilename: string;
  fileType: ImportFileType;
  mimeType: string | null;
  size: number;
  sha256: string;
  storagePath: string;
  createdAt: Date;
  expiresAt: Date;
  lastValidationHash: string | null;
}

export interface ParsedImportCell {
  value: string | number | boolean | Date | null;
  formula: boolean;
  merged: boolean;
  error: boolean;
}

export interface ParsedImportSheet {
  name: string;
  state: "visible" | "hidden" | "veryHidden";
  rowCount: number;
  columnCount: number;
  rows: ParsedImportCell[][];
}

export interface ParsedImportFile {
  fileType: ImportFileType;
  sheets: ParsedImportSheet[];
  detectedEncoding: DetectedImportEncoding | null;
  detectedDelimiter: DetectedImportDelimiter | null;
}

export interface NormalizedImportRow {
  rowNumber: number;
  data: RecordData;
  relations: Array<{ field: RecordField; targetIds: string[] }>;
}

export interface RelationLabelIndex {
  byNormalizedLabel: Map<string, string[]>;
}

export interface ImportResolutionContext {
  optionsByField: Map<string, Map<string, string>>;
  relationsByField: Map<string, RelationLabelIndex>;
}

export interface ExportArtifact {
  path: string;
  filename: string;
  contentType: string;
  rowCount: number;
}
