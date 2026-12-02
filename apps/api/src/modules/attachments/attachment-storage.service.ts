import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

import { HttpStatus, Injectable, Logger, OnModuleInit } from "@nestjs/common";

import { ApiException } from "../../common/api.exception";
import { attachmentStorageRoot, attachmentTempRoot } from "./attachment.constants";
import type { AttachmentUploadFile, StoredAttachmentFile } from "./attachments.types";
import type { ValidatedAttachmentFile } from "./attachment-file-validator";

const TEMP_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const UUID_FILENAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHARD = /^[0-9a-f]{2}$/i;
const PURGE_MANIFEST = /^([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.json$/i;

interface PurgeManifest {
  attachmentId: string;
  storagePath: string;
  stagedName: string;
  stagedAt: string;
}

@Injectable()
export class AttachmentStorageService implements OnModuleInit {
  private readonly logger = new Logger(AttachmentStorageService.name);
  readonly root = attachmentStorageRoot();
  readonly tempRoot = attachmentTempRoot();
  readonly purgeRoot = resolve(this.root, ".purge");

  async onModuleInit(): Promise<void> {
    this.assertPrivateRoot();
    await this.ensureDirectories();
    await this.cleanupExpiredTempFiles();
  }

  async ensureDirectories(): Promise<void> {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await mkdir(this.tempRoot, { recursive: true, mode: 0o700 });
    await mkdir(this.purgeRoot, { recursive: true, mode: 0o700 });
    await this.assertNoSymlinkComponents(this.tempRoot);
    await this.assertNoSymlinkComponents(this.purgeRoot);
    await this.bestEffortChmod(this.root, 0o700);
    await this.bestEffortChmod(this.tempRoot, 0o700);
    await this.bestEffortChmod(this.purgeRoot, 0o700);
  }

  async store(
    file: AttachmentUploadFile,
    validated: ValidatedAttachmentFile,
  ): Promise<StoredAttachmentFile> {
    await this.ensureDirectories();
    const id = randomUUID();
    const storedName = id;
    const storagePath = `${id.slice(0, 2)}/${id.slice(2, 4)}/${id}`;
    const finalPath = this.resolveStoragePath(storagePath);
    await this.assertNoSymlinkComponents(dirname(finalPath));
    await mkdir(dirname(finalPath), { recursive: true, mode: 0o700 });
    await this.assertNoSymlinkComponents(dirname(finalPath));
    await this.bestEffortChmod(dirname(finalPath), 0o700);
    try {
      if (file.path) {
        await rename(file.path, finalPath);
      } else if (file.buffer) {
        await writeFile(finalPath, file.buffer, { flag: "wx", mode: 0o600 });
      } else {
        throw new Error("missing upload source");
      }
      await this.bestEffortChmod(finalPath, 0o600);
    } catch {
      await rm(finalPath, { force: true }).catch(() => undefined);
      throw new ApiException(
        HttpStatus.INTERNAL_SERVER_ERROR,
        "ATTACHMENT_STORAGE_ERROR",
        "附件存储失败",
      );
    }
    return {
      id,
      originalName: validated.originalName,
      storedName,
      storagePath,
      mimeType: validated.mimeType,
      fileSize: validated.size,
      sha256: validated.sha256,
      tempPath: file.path ?? "",
      finalPath,
    };
  }

  async removeTemp(path: string | undefined): Promise<void> {
    if (!path) return;
    if (!this.isInside(path, this.tempRoot)) return;
    await rm(path, { force: true }).catch(() => undefined);
  }

  async removeFinal(path: string | undefined): Promise<void> {
    if (!path || resolve(path) === this.root || !this.isInside(path, this.root) || this.isInside(path, this.tempRoot)) return;
    await rm(path, { force: true }).catch(() => undefined);
  }

  async cleanupUploads(files: AttachmentUploadFile[]): Promise<void> {
    await Promise.all(files.map((file) => this.removeTemp(file.path)));
  }

  async cleanupExpiredTempFiles(now = Date.now()): Promise<void> {
    const entries = await readdir(this.tempRoot, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isFile() || entry.isSymbolicLink()) continue;
      const path = resolve(this.tempRoot, entry.name);
      const info = await stat(path).catch(() => null);
      if (info && now - info.mtimeMs > TEMP_MAX_AGE_MS) {
        await rm(path, { force: true }).catch(() => undefined);
      }
    }
  }

  async cleanupOrphanFiles(knownStoragePaths: Set<string>, now = Date.now()): Promise<number> {
    await this.ensureDirectories();
    let removed = 0;
    const firstLevel = await readdir(this.root, { withFileTypes: true }).catch(() => []);
    for (const first of firstLevel) {
      if (!first.isDirectory() || first.isSymbolicLink() || !SHARD.test(first.name)) continue;
      const firstPath = resolve(this.root, first.name);
      const secondLevel = await readdir(firstPath, { withFileTypes: true }).catch(() => []);
      for (const second of secondLevel) {
        if (!second.isDirectory() || second.isSymbolicLink() || !SHARD.test(second.name)) continue;
        const secondPath = resolve(firstPath, second.name);
        const files = await readdir(secondPath, { withFileTypes: true }).catch(() => []);
        for (const file of files) {
          if (!file.isFile() || file.isSymbolicLink() || !UUID_FILENAME.test(file.name)) continue;
          const storagePath = `${first.name}/${second.name}/${file.name}`;
          if (knownStoragePaths.has(storagePath)) continue;
          const path = resolve(secondPath, file.name);
          const info = await stat(path).catch(() => null);
          if (info && now - info.mtimeMs > TEMP_MAX_AGE_MS) {
            await rm(path, { force: true }).catch(() => undefined);
            removed += 1;
          }
        }
      }
    }
    return removed;
  }

  async readablePath(storagePath: string): Promise<string> {
    const path = this.resolveStoragePath(storagePath);
    await this.assertNoSymlinkComponents(path);
    const info = await lstat(path).catch(() => null);
    if (!info) {
      this.logger.warn("Attachment metadata exists but the stored file is missing");
      throw new ApiException(
        HttpStatus.NOT_FOUND,
        "ATTACHMENT_FILE_MISSING",
        "附件文件不可用",
      );
    }
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new ApiException(
        HttpStatus.NOT_FOUND,
        "ATTACHMENT_NOT_FOUND",
        "附件不存在或不可访问",
      );
    }
    return path;
  }

  async isAvailable(storagePath: string): Promise<boolean> {
    try {
      await this.readablePath(storagePath);
      return true;
    } catch {
      return false;
    }
  }

  async stagePurge(
    attachmentId: string,
    storagePath: string,
  ): Promise<{ attachmentId: string; originalPath: string; stagedPath: string }> {
    if (!UUID_FILENAME.test(attachmentId)) throw this.invalidStorageKey();
    if (storagePath !== this.generatedStoragePath(attachmentId)) throw this.invalidStorageKey();
    await this.ensureDirectories();
    const originalPath = await this.readablePath(storagePath);
    const nonce = randomUUID();
    const stagedName = `${attachmentId}.${nonce}.purge`;
    const stagedPath = resolve(this.purgeRoot, stagedName);
    const manifestPath = resolve(this.purgeRoot, `${attachmentId}.${nonce}.json`);
    await this.assertNoSymlinkComponents(this.purgeRoot);
    const manifest: PurgeManifest = {
      attachmentId,
      storagePath,
      stagedName,
      stagedAt: new Date().toISOString(),
    };
    await writeFile(manifestPath, JSON.stringify(manifest), { flag: "wx", mode: 0o600 });
    try {
      await rename(originalPath, stagedPath);
    } catch {
      await unlink(manifestPath).catch(() => undefined);
      throw new ApiException(HttpStatus.INTERNAL_SERVER_ERROR, "ATTACHMENT_PURGE_STAGING_FAILED", "附件永久删除暂存失败");
    }
    return { attachmentId, originalPath, stagedPath };
  }

  async commitStagedPurge(stagedPath: string): Promise<void> {
    const { manifestPath } = this.stagedPaths(stagedPath);
    const info = await lstat(stagedPath).catch(() => null);
    if (info && (info.isSymbolicLink() || !info.isFile())) {
      this.logger.warn("Ignored unsafe staged attachment purge entry");
      return;
    }
    if (info) await unlink(stagedPath);
    await unlink(manifestPath).catch(() => undefined);
  }

  async restoreStagedPurge(originalPath: string, stagedPath: string): Promise<void> {
    const { manifestPath } = this.stagedPaths(stagedPath);
    const normalizedOriginal = resolve(originalPath);
    if (!this.isInside(normalizedOriginal, this.root) || this.isInside(normalizedOriginal, this.tempRoot) || this.isInside(normalizedOriginal, this.purgeRoot)) throw this.invalidStorageKey();
    const stagedInfo = await lstat(stagedPath).catch(() => null);
    if (stagedInfo && (stagedInfo.isSymbolicLink() || !stagedInfo.isFile())) throw this.invalidStorageKey();
    const originalInfo = await lstat(normalizedOriginal).catch(() => null);
    if (!stagedInfo) {
      if (originalInfo?.isFile() && !originalInfo.isSymbolicLink()) await unlink(manifestPath).catch(() => undefined);
      return;
    }
    if (originalInfo?.isFile() && !originalInfo.isSymbolicLink()) {
      await unlink(stagedPath);
      await unlink(manifestPath).catch(() => undefined);
      return;
    }
    await mkdir(dirname(normalizedOriginal), { recursive: true, mode: 0o700 });
    await this.assertNoSymlinkComponents(dirname(normalizedOriginal));
    await rename(stagedPath, normalizedOriginal);
    await unlink(manifestPath).catch(() => undefined);
  }

  async reconcileStagedPurges(existingAttachmentIds: ReadonlySet<string>): Promise<void> {
    await this.ensureDirectories();
    const entries = await readdir(this.purgeRoot, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const match = PURGE_MANIFEST.exec(entry.name);
      if (!match || !entry.isFile() || entry.isSymbolicLink()) continue;
      try {
        const manifestPath = resolve(this.purgeRoot, entry.name);
        const manifest = await this.readPurgeManifest(manifestPath, match[1]!);
        if (!manifest) continue;
        const stagedPath = resolve(this.purgeRoot, manifest.stagedName);
        if (existingAttachmentIds.has(manifest.attachmentId)) {
          const originalPath = this.resolveStoragePath(manifest.storagePath);
          await this.restoreStagedPurge(originalPath, stagedPath);
        } else {
          await this.commitStagedPurge(stagedPath);
        }
      } catch {
        this.logger.warn("Attachment purge reconciliation left an unsafe or inconsistent entry untouched");
      }
    }
  }

  createDownloadStream(path: string) {
    return createReadStream(path);
  }

  resolveStoragePath(storagePath: string): string {
    if (!storagePath || isAbsolute(storagePath) || storagePath.includes("\0")) {
      throw this.invalidStorageKey();
    }
    const path = resolve(this.root, storagePath);
    if (!this.isInside(path, this.root) || this.isInside(path, this.tempRoot)) {
      throw this.invalidStorageKey();
    }
    return path;
  }

  private stagedPaths(stagedPath: string): { manifestPath: string } {
    const normalized = resolve(stagedPath);
    if (!this.isInside(normalized, this.purgeRoot) || !normalized.endsWith(".purge")) throw this.invalidStorageKey();
    const manifestPath = normalized.slice(0, -".purge".length) + ".json";
    return { manifestPath };
  }

  private async readPurgeManifest(path: string, expectedAttachmentId: string): Promise<PurgeManifest | null> {
    try {
      const value: unknown = JSON.parse(await readFile(path, "utf8"));
      if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
      const manifest = value as Record<string, unknown>;
      if (!UUID_FILENAME.test(expectedAttachmentId) || manifest.attachmentId !== expectedAttachmentId || typeof manifest.storagePath !== "string" || manifest.storagePath !== this.generatedStoragePath(expectedAttachmentId) || typeof manifest.stagedName !== "string" || typeof manifest.stagedAt !== "string" || !new RegExp(`^${expectedAttachmentId}\\.[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\\.purge$`, "i").test(manifest.stagedName)) return null;
      this.resolveStoragePath(manifest.storagePath);
      return manifest as unknown as PurgeManifest;
    } catch {
      this.logger.warn("Ignored malformed attachment purge manifest");
      return null;
    }
  }

  private assertPrivateRoot(): void {
    const normalized = this.root.split(sep).join("/").toLowerCase();
    if (normalized.includes("/public/") || normalized.endsWith("/public") || normalized.includes("/apps/web/public")) {
      throw new Error("FILE_STORAGE_ROOT must not be inside a public/static directory");
    }
  }

  private generatedStoragePath(attachmentId: string): string {
    return `${attachmentId.slice(0, 2)}/${attachmentId.slice(2, 4)}/${attachmentId}`;
  }

  private isInside(path: string, root: string): boolean {
    const relation = relative(root, resolve(path));
    return relation === "" || (!relation.startsWith("..") && !isAbsolute(relation));
  }

  private async assertNoSymlinkComponents(path: string): Promise<void> {
    const target = resolve(path);
    if (!this.isInside(target, this.root)) throw this.invalidStorageKey();
    const relation = relative(this.root, target);
    const components = relation ? relation.split(sep) : [];
    let current = this.root;
    for (const component of ["", ...components]) {
      if (component) current = resolve(current, component);
      const info = await lstat(current).catch(() => null);
      if (info?.isSymbolicLink()) throw this.invalidStorageKey();
      if (info && current !== target && !info.isDirectory()) throw this.invalidStorageKey();
    }
  }

  private invalidStorageKey(): ApiException {
    this.logger.error("Invalid attachment storage key");
    return new ApiException(
      HttpStatus.NOT_FOUND,
      "ATTACHMENT_NOT_FOUND",
      "附件不存在或不可访问",
    );
  }

  private async bestEffortChmod(path: string, mode: number): Promise<void> {
    await chmod(path, mode).catch(() => undefined);
  }
}
