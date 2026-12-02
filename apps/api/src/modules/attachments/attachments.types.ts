import type { AttachmentDto } from "@internal-multitable/shared";

export interface AttachmentUploadFile {
  originalname: string;
  mimetype?: string;
  size?: number;
  path?: string;
  buffer?: Buffer;
}

export interface StoredAttachmentFile {
  id: string;
  originalName: string;
  storedName: string;
  storagePath: string;
  mimeType: string;
  fileSize: number;
  sha256: string;
  tempPath: string;
  finalPath: string;
}

export interface AttachmentMaterialization {
  data: Record<string, AttachmentDto[]>;
}

export interface AttachmentDownload {
  id: string;
  recordId: string;
  fieldId: string;
  tableId: string;
  originalName: string;
  mimeType: string;
  fileSize: number;
  path: string;
}
