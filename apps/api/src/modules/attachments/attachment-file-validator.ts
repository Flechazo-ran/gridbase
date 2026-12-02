import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { extname } from "node:path";

import { HttpStatus, Injectable } from "@nestjs/common";
import { fromBuffer as fileTypeFromBuffer, fromFile as fileTypeFromFile } from "file-type";

import { ApiException } from "../../common/api.exception";
import {
  ATTACHMENT_FORBIDDEN_EXTENSIONS,
  MAX_ATTACHMENT_FILE_BYTES,
  MAX_ATTACHMENT_FILENAME_LENGTH,
  MAX_ATTACHMENT_REQUEST_BYTES,
} from "./attachment.constants";
import type { AttachmentUploadFile } from "./attachments.types";

const MIME_BY_EXTENSION: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  txt: "text/plain",
  csv: "text/csv",
  md: "text/markdown",
  json: "application/json",
  xml: "application/xml",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  zip: "application/zip",
  rar: "application/vnd.rar",
  "7z": "application/x-7z-compressed",
};

interface Detection {
  mime: string | undefined;
  office: boolean;
  zip: boolean;
}

export interface ValidatedAttachmentFile {
  path: string;
  originalName: string;
  mimeType: string;
  size: number;
  sha256: string;
}

export function assertAttachmentFileSize(size: number): void {
  if (size === 0) throw new ApiException(HttpStatus.BAD_REQUEST, "FILE_EMPTY", "不能上传空文件");
  if (size > MAX_ATTACHMENT_FILE_BYTES) {
    throw new ApiException(
      HttpStatus.PAYLOAD_TOO_LARGE,
      "FILE_TOO_LARGE",
      "单个附件不能超过 100 MB",
      { maxBytes: MAX_ATTACHMENT_FILE_BYTES },
    );
  }
}

export function assertAttachmentRequestSize(sizes: readonly number[]): void {
  const totalBytes = sizes.reduce((total, size) => total + size, 0);
  if (totalBytes > MAX_ATTACHMENT_REQUEST_BYTES) {
    throw new ApiException(
      HttpStatus.PAYLOAD_TOO_LARGE,
      "FILE_TOO_LARGE",
      "单次上传总大小超过允许范围",
      { maxRequestBytes: MAX_ATTACHMENT_REQUEST_BYTES },
    );
  }
}

@Injectable()
export class AttachmentFileValidator {
  async validate(file: AttachmentUploadFile): Promise<ValidatedAttachmentFile> {
    const decodedName = this.decodeMultipartFilename(file.originalname);
    const originalName = this.sanitizeFilename(decodedName);
    const originalLength = Array.from(decodedName ?? "").length;
    if (originalLength > MAX_ATTACHMENT_FILENAME_LENGTH) {
      throw this.error("FILE_NAME_TOO_LONG", "文件名不能超过 255 个字符");
    }
    const extension = this.extension(originalName);
    if (extension && ATTACHMENT_FORBIDDEN_EXTENSIONS.includes(extension as never)) {
      throw this.error("FILE_TYPE_NOT_ALLOWED", "该文件类型不允许作为附件");
    }

    const path = file.path;
    let size: number;
    let input: Buffer | string;
    if (path) {
      const info = await stat(path).catch(() => null);
      if (!info || !info.isFile()) throw this.error("ATTACHMENT_STORAGE_ERROR", "附件临时文件不可用");
      size = info.size;
      input = path;
    } else if (file.buffer) {
      size = file.buffer.length;
      input = file.buffer;
    } else {
      throw this.error("ATTACHMENT_STORAGE_ERROR", "附件上传内容不可用");
    }
    assertAttachmentFileSize(size);

    const detection = await this.detect(input, extension);
    await this.assertTextSafety(input, extension);
    const expected = extension ? MIME_BY_EXTENSION[extension] : undefined;
    if (expected && extension && !this.mimeCompatible(file.mimetype, expected, detection, extension)) {
      throw this.error("FILE_TYPE_MISMATCH", "文件扩展名、MIME 或文件签名不匹配");
    }
    const sha256 = await this.hash(input);
    return { path: path ?? "", originalName, mimeType: expected ?? this.resolveMime(file.mimetype, detection.mime, extension), size, sha256 };
  }

  sanitizeFilename(input: string): string {
    const normalized = Array.from(String(input ?? ""), (character) => {
      const code = character.charCodeAt(0);
      return character === "\\" || character === "/" || code === 0 || code < 32 || code === 127
        ? "_"
        : character;
    }).join("");
    const parts = normalized.split(/[\\/]/g);
    const basename = parts[parts.length - 1] || "attachment";
    return basename.replace(/^\.+$/, "_");
  }

  private decodeMultipartFilename(input: string): string {
    const value = String(input ?? "");
    // Multer/busboy exposes UTF-8 multipart filenames as a Latin-1 string in some clients.
    if (!/[\u00c2-\u00f6][\u0080-\u00bf]/.test(value)) return value;
    const decoded = Buffer.from(value, "latin1").toString("utf8");
    return decoded.includes("\ufffd") ? value : decoded;
  }

  private extension(filename: string): string | undefined {
    const extension = extname(filename).slice(1).toLowerCase();
    return extension || undefined;
  }

  private async detect(input: Buffer | string, extension: string | undefined): Promise<Detection> {
    let mime: string | undefined;
    try {
      const result = typeof input === "string"
        ? await fileTypeFromFile(input)
        : await fileTypeFromBuffer(input);
      mime = result?.mime;
    } catch {
      mime = undefined;
    }
    const header = await this.readPrefix(input, 512);
    const zip = header[0] === 0x50 && header[1] === 0x4b;
    const office = zip && extension !== undefined && (await this.looksLikeOpenXml(input, extension));
    if (office) {
      if (extension === "docx") mime = MIME_BY_EXTENSION.docx;
      if (extension === "xlsx") mime = MIME_BY_EXTENSION.xlsx;
      if (extension === "pptx") mime = MIME_BY_EXTENSION.pptx;
    }
    if (extension === "doc" || extension === "xls" || extension === "ppt") {
      const ole = header[0] === 0xd0 && header[1] === 0xcf && header[2] === 0x11 && header[3] === 0xe0;
      if (ole) mime = "application/x-cfb";
    }
    const rar = header.subarray(0, 7).equals(Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00]))
      || header.subarray(0, 8).equals(Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00]));
    const sevenZip = header.subarray(0, 6).equals(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]));
    if (extension === "rar" && rar) mime = MIME_BY_EXTENSION.rar;
    if (extension === "7z" && sevenZip) mime = MIME_BY_EXTENSION["7z"];
    return { mime, office, zip };
  }

  private resolveMime(browserMime: string | undefined, detectedMime: string | undefined, extension: string | undefined): string {
    if (detectedMime) return detectedMime;
    if (extension && MIME_BY_EXTENSION[extension]) return MIME_BY_EXTENSION[extension]!;
    const browser = (browserMime ?? "").trim().toLowerCase();
    return browser && browser !== "application/octet-stream" ? browser : "application/octet-stream";
  }

  private mimeCompatible(
    browserMime: string | undefined,
    expected: string,
    detection: Detection,
    extension: string,
  ): boolean {
    const browser = (browserMime ?? "").toLowerCase();
    const browserOkay = !browser || browser === "application/octet-stream" || browser === expected ||
      (extension === "jpg" && browser === "image/jpeg") || (extension === "jpeg" && browser === "image/jpeg");
    if (!browserOkay) return false;
    if (["txt", "csv", "md", "json", "xml"].includes(extension)) return detection.mime === undefined || detection.mime.startsWith("text/") || detection.mime === expected;
    if (["docx", "xlsx", "pptx"].includes(extension)) return detection.office;
    if (extension === "zip") return detection.zip;
    if (extension === "rar") return detection.mime === "application/vnd.rar" || detection.mime === "application/x-rar-compressed";
    if (extension === "7z") return detection.mime === "application/x-7z-compressed";
    if (["doc", "xls", "ppt"].includes(extension)) return detection.mime === "application/x-cfb" || detection.mime === expected;
    return detection.mime === expected;
  }


  private async looksLikeOpenXml(input: Buffer | string, extension: string): Promise<boolean> {
    const requiredPrefix = extension === "docx" ? "word/" : extension === "xlsx" ? "xl/" : extension === "pptx" ? "ppt/" : null;
    if (!requiredPrefix) return false;
    if (typeof input !== "string") {
      return input.includes(Buffer.from("[Content_Types].xml")) && input.includes(Buffer.from(requiredPrefix));
    }
    try {
      const { default: yauzl } = await import("yauzl");
      return await new Promise<boolean>((resolve) => {
        yauzl.open(input, { lazyEntries: true }, (error, zip) => {
          if (error || !zip) return resolve(false);
          let hasContentTypes = false;
          let hasPackagePart = false;
          zip.readEntry();
          zip.on("entry", (entry: { fileName: string }) => {
            const name = entry.fileName.replaceAll("\\", "/");
            if (name.startsWith("/") || name.split("/").includes("..")) {
              zip.close();
              return resolve(false);
            }
            if (name === "[Content_Types].xml") hasContentTypes = true;
            if (name.startsWith(requiredPrefix)) hasPackagePart = true;
            if (hasContentTypes && hasPackagePart) {
              zip.close();
              return resolve(true);
            }
            zip.readEntry();
          });
          zip.on("end", () => resolve(hasContentTypes && hasPackagePart));
          zip.on("error", () => resolve(false));
        });
      });
    } catch {
      return false;
    }
  }

  private async assertTextSafety(input: Buffer | string, extension: string | undefined): Promise<void> {
    if (!extension || !["txt", "csv", "md", "json", "xml"].includes(extension)) return;
    if (Buffer.isBuffer(input)) {
      if (input.includes(0)) throw this.error("FILE_TYPE_MISMATCH", "文本附件包含二进制内容");
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const stream = createReadStream(input);
      let failed = false;
      stream.on("data", (chunk) => {
        if (!failed && Buffer.isBuffer(chunk) && chunk.some((byte) => byte === 0)) {
          failed = true;
          stream.destroy(this.error("FILE_TYPE_MISMATCH", "文本附件包含二进制内容"));
        }
      });
      stream.once("end", resolve);
      stream.once("error", reject);
    });
  }

  private async readPrefix(input: Buffer | string, size: number): Promise<Buffer> {
    if (Buffer.isBuffer(input)) return input.subarray(0, size);
    const handle = await import("node:fs/promises").then((fs) => fs.open(input, "r"));
    try {
      const buffer = Buffer.alloc(size);
      const result = await handle.read(buffer, 0, size, 0);
      return buffer.subarray(0, result.bytesRead);
    } finally {
      await handle.close();
    }
  }

  private async hash(input: Buffer | string): Promise<string> {
    const hash = createHash("sha256");
    if (Buffer.isBuffer(input)) {
      hash.update(input);
      return hash.digest("hex");
    }
    await new Promise<void>((resolve, reject) => {
      const stream = createReadStream(input);
      stream.on("data", (chunk) => hash.update(chunk));
      stream.once("end", () => resolve());
      stream.once("error", reject);
    });
    return hash.digest("hex");
  }

  private error(code: string, message: string, details: Record<string, unknown> = {}): ApiException {
    const status = code === "FILE_TOO_LARGE" || code === "FILE_COUNT_EXCEEDED"
      ? HttpStatus.PAYLOAD_TOO_LARGE
      : HttpStatus.BAD_REQUEST;
    return new ApiException(status, code, message, details);
  }
}
