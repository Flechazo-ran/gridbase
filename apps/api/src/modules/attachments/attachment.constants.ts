import { resolve } from "node:path";

export const MAX_ATTACHMENT_FILE_BYTES = 100 * 1024 * 1024;
export const MAX_ATTACHMENT_FILES_PER_REQUEST = 20;
export const MAX_ATTACHMENT_REQUEST_BYTES = 200 * 1024 * 1024;
export const MAX_ATTACHMENT_FILENAME_LENGTH = 255;
export const DEFAULT_ATTACHMENT_MAX_FILES = 20;

export function attachmentStorageRoot(): string {
  return resolve(process.env.FILE_STORAGE_ROOT || resolve(__dirname, "../../../../../storage/attachments"));
}

export function attachmentTempRoot(): string {
  return resolve(attachmentStorageRoot(), ".tmp");
}

export const ATTACHMENT_ALLOWED_EXTENSIONS = [
  "pdf", "png", "jpg", "jpeg", "webp", "gif", "txt", "csv", "md", "json", "xml",
  "doc", "docx", "xls", "xlsx", "ppt", "pptx", "zip", "rar", "7z",
] as const;

export type AttachmentExtension = (typeof ATTACHMENT_ALLOWED_EXTENSIONS)[number];

export const ATTACHMENT_FORBIDDEN_EXTENSIONS = [
  "html", "htm", "svg", "js", "mjs", "cjs", "exe", "dll", "com", "bat", "cmd", "ps1",
  "sh", "app", "dmg", "pkg", "jar",
] as const;
