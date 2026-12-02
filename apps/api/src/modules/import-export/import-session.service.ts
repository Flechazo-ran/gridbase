import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { HttpStatus, Injectable, OnModuleDestroy } from "@nestjs/common";

import type { ImportFileType } from "@internal-multitable/shared";

import { ApiException } from "../../common/api.exception";
import {
  DEFAULT_IMPORT_SESSION_TTL_MS,
  MAX_IMPORT_FILE_BYTES,
} from "./import-export.constants";
import type { ImportSession, UploadedImportFile } from "./import-export.types";

const IMPORT_MIME_TYPES: Record<ImportFileType, ReadonlySet<string>> = {
  xlsx: new Set([
    "application/octet-stream",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/x-zip-compressed",
    "application/zip",
  ]),
  csv: new Set([
    "application/csv",
    "application/octet-stream",
    "application/vnd.ms-excel",
    "text/comma-separated-values",
    "text/csv",
    "text/plain",
  ]),
};

function importError(status: HttpStatus, code: string, message: string): ApiException {
  return new ApiException(status, code, message);
}

@Injectable()
export class ImportSessionService implements OnModuleDestroy {
  private readonly sessions = new Map<string, ImportSession>();
  private readonly tempDirectory = process.env.IMPORT_TMP_DIR?.trim()
    ? path.resolve(process.env.IMPORT_TMP_DIR)
    : path.resolve(__dirname, "../../../../../storage/tmp/imports");
  private readonly ttlMs = this.readTtl();
  private readonly cleanupTimer = setInterval(() => void this.cleanupExpired(), 60_000);

  constructor() {
    this.cleanupTimer.unref();
  }

  async create(
    file: UploadedImportFile,
    ownerUserId: string,
    tableId: string,
  ): Promise<ImportSession> {
    if (!file || !Buffer.isBuffer(file.buffer)) {
      throw importError(HttpStatus.BAD_REQUEST, "IMPORT_FILE_INVALID", "请选择要导入的文件");
    }
    if (file.size <= 0 || file.buffer.length <= 0) {
      throw importError(HttpStatus.BAD_REQUEST, "IMPORT_FILE_INVALID", "导入文件为空");
    }
    if (file.size > MAX_IMPORT_FILE_BYTES || file.buffer.length > MAX_IMPORT_FILE_BYTES) {
      throw importError(HttpStatus.PAYLOAD_TOO_LARGE, "IMPORT_FILE_TOO_LARGE", "导入文件不能超过 20 MB");
    }

    const fileType = this.detectFileType(file.originalname, file.buffer);
    const mimeType = this.validateMimeType(fileType, file.mimetype);
    const id = randomBytes(32).toString("base64url");
    const storedName = `${randomUUID()}.${fileType}`;
    await mkdir(this.tempDirectory, { recursive: true, mode: 0o700 });
    const storagePath = path.join(this.tempDirectory, storedName);
    await writeFile(storagePath, file.buffer, { mode: 0o600, flag: "wx" });
    const now = new Date();
    const session: ImportSession = {
      id,
      ownerUserId,
      tableId,
      originalFilename: this.cleanOriginalFilename(file.originalname),
      fileType,
      mimeType,
      size: file.buffer.length,
      sha256: createHash("sha256").update(file.buffer).digest("hex"),
      storagePath,
      createdAt: now,
      expiresAt: new Date(now.getTime() + this.ttlMs),
      lastValidationHash: null,
    };
    this.sessions.set(id, session);
    return session;
  }

  async get(id: string, ownerUserId: string, tableId: string): Promise<ImportSession> {
    const session = this.sessions.get(id);
    if (!session) {
      throw importError(HttpStatus.NOT_FOUND, "IMPORT_SESSION_NOT_FOUND", "导入会话不存在");
    }
    if (session.expiresAt.getTime() <= Date.now()) {
      await this.remove(session.id);
      throw importError(HttpStatus.GONE, "IMPORT_SESSION_EXPIRED", "导入会话已过期，请重新上传文件");
    }
    if (session.ownerUserId !== ownerUserId || session.tableId !== tableId) {
      throw importError(HttpStatus.FORBIDDEN, "IMPORT_SESSION_FORBIDDEN", "无权访问该导入会话");
    }
    return session;
  }

  read(session: ImportSession): Promise<Buffer> {
    return readFile(session.storagePath);
  }

  rememberValidation(session: ImportSession, validationHash: string | null): void {
    const current = this.sessions.get(session.id);
    if (current) current.lastValidationHash = validationHash;
  }

  async cancel(id: string, ownerUserId: string, tableId: string): Promise<void> {
    const session = await this.get(id, ownerUserId, tableId);
    await this.remove(session.id);
  }

  async remove(id: string): Promise<void> {
    const session = this.sessions.get(id);
    if (!session) return;
    this.sessions.delete(id);
    await unlink(session.storagePath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }

  async cleanupExpired(): Promise<void> {
    const expired = [...this.sessions.values()]
      .filter((session) => session.expiresAt.getTime() <= Date.now())
      .map((session) => session.id);
    await Promise.all(expired.map((id) => this.remove(id)));
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.cleanupTimer);
    await Promise.all([...this.sessions.keys()].map((id) => this.remove(id)));
  }

  private detectFileType(filename: string, buffer: Buffer): ImportFileType {
    const extension = path.extname(filename).toLowerCase();
    if (extension === ".xlsx") {
      if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
        throw importError(HttpStatus.BAD_REQUEST, "IMPORT_FILE_INVALID", "XLSX 文件签名不合法");
      }
      return "xlsx";
    }
    if (extension === ".csv") {
      if (buffer.includes(0)) {
        throw importError(HttpStatus.BAD_REQUEST, "IMPORT_FILE_INVALID", "CSV 必须是文本文件");
      }
      return "csv";
    }
    throw importError(
      HttpStatus.UNSUPPORTED_MEDIA_TYPE,
      "IMPORT_FILE_TYPE_NOT_ALLOWED",
      "只支持 .xlsx 和 .csv 文件",
    );
  }

  private cleanOriginalFilename(filename: string): string {
    const cleaned = [...filename.normalize("NFC")]
      .map((character) => {
        const code = character.charCodeAt(0);
        return code <= 0x1f || code === 0x7f || character === "/" || character === "\\"
          ? "_"
          : character;
      })
      .join("")
      .slice(0, 255);
    return cleaned || "import-file";
  }

  private validateMimeType(fileType: ImportFileType, rawMimeType?: string): string | null {
    const mimeType = rawMimeType?.split(";", 1)[0]?.trim().toLowerCase();
    if (!mimeType) return null;
    if (!IMPORT_MIME_TYPES[fileType].has(mimeType)) {
      throw importError(
        HttpStatus.UNSUPPORTED_MEDIA_TYPE,
        "IMPORT_FILE_TYPE_NOT_ALLOWED",
        `上传内容类型与 .${fileType} 文件不匹配`,
      );
    }
    return mimeType;
  }

  private readTtl(): number {
    const configured = Number.parseInt(process.env.IMPORT_SESSION_TTL_MS ?? "", 10);
    return Number.isFinite(configured) && configured > 0
      ? configured
      : DEFAULT_IMPORT_SESSION_TTL_MS;
  }
}
