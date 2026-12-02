import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, unlink, utimes, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

import { AttachmentStorageService } from "./attachment-storage.service";

describe("AttachmentStorageService", () => {
  const originalRoot = process.env.FILE_STORAGE_ROOT;
  let testRoot: string;
  let service: AttachmentStorageService;

  beforeEach(async () => {
    testRoot = await mkdtemp(join(tmpdir(), "imt-attachments-storage-"));
    process.env.FILE_STORAGE_ROOT = testRoot;
    service = new AttachmentStorageService();
    await service.onModuleInit();
  });

  afterEach(async () => {
    await rm(testRoot, { recursive: true, force: true });
    if (originalRoot === undefined) delete process.env.FILE_STORAGE_ROOT;
    else process.env.FILE_STORAGE_ROOT = originalRoot;
  });

  it("stores under a generated private key and never uses the original filename as a path", async () => {
    const payload = Buffer.from("attachment bytes");
    const stored = await service.store(
      { originalname: "../../display name.txt", mimetype: "text/plain", buffer: payload },
      { path: "", originalName: ".._.._display name.txt", mimeType: "text/plain", size: payload.length, sha256: "a".repeat(64) },
    );
    expect(stored.storedName).toMatch(/^[0-9a-f-]{36}$/i);
    expect(stored.storagePath).not.toContain("display name");
    expect(relative(service.root, stored.finalPath)).not.toMatch(/^\.\./);
    await expect(readFile(stored.finalPath)).resolves.toEqual(payload);
    expect((await stat(stored.finalPath)).mode & 0o777).toBe(0o600);
  });

  it("stores same-name uploads under distinct UUID-backed physical keys", async () => {
    const validated = { path: "", originalName: "同名.pdf", mimeType: "application/pdf", size: 4, sha256: "a".repeat(64) };
    const first = await service.store(
      { originalname: "同名.pdf", mimetype: "application/pdf", buffer: Buffer.from("one1") },
      validated,
    );
    const second = await service.store(
      { originalname: "同名.pdf", mimetype: "application/pdf", buffer: Buffer.from("two2") },
      validated,
    );
    expect(first.storedName).not.toBe(second.storedName);
    expect(first.storagePath).not.toBe(second.storagePath);
    await expect(readFile(first.finalPath, "utf8")).resolves.toBe("one1");
    await expect(readFile(second.finalPath, "utf8")).resolves.toBe("two2");
  });

  it("cleans only owned temp and failed final files", async () => {
    const temp = join(service.tempRoot, "owned-temp");
    await writeFile(temp, "temporary");
    await service.removeTemp(temp);
    await expect(stat(temp)).rejects.toMatchObject({ code: "ENOENT" });
    const outside = join(testRoot, "outside-probe");
    await writeFile(outside, "preserve");
    await service.removeTemp(outside);
    await expect(readFile(outside, "utf8")).resolves.toBe("preserve");
  });

  it("rejects traversal keys and symbolic links without exposing a filesystem path", async () => {
    expect(() => service.resolveStoragePath("../../etc/passwd")).toThrow();
    const shard = join(service.root, "aa", "bb");
    await mkdir(shard, { recursive: true });
    const link = join(shard, "11111111-1111-4111-8111-111111111111");
    await symlink("/etc/hosts", link);
    await expect(service.readablePath("aa/bb/11111111-1111-4111-8111-111111111111"))
      .rejects.toMatchObject({ response: { code: "ATTACHMENT_NOT_FOUND" } });
  });

  it("rejects a storage root inside a public directory", async () => {
    process.env.FILE_STORAGE_ROOT = resolve(testRoot, "public", "attachments");
    const unsafe = new AttachmentStorageService();
    await expect(unsafe.onModuleInit()).rejects.toThrow("must not be inside a public/static directory");
  });

  it("removes only expired server-keyed disk orphans and preserves every DB-known path", async () => {
    const orphan = "aa/bb/11111111-1111-4111-8111-111111111111";
    const known = "aa/bb/22222222-2222-4222-8222-222222222222";
    for (const path of [orphan, known]) {
      const absolute = join(service.root, path);
      await mkdir(join(service.root, "aa", "bb"), { recursive: true });
      await writeFile(absolute, path);
      const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
      await utimes(absolute, old, old);
    }
    await expect(service.cleanupOrphanFiles(new Set([known]))).resolves.toBe(1);
    await expect(stat(join(service.root, orphan))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(join(service.root, known), "utf8")).resolves.toBe(known);
  });

  it("stages physical purge and restores bytes when the database transaction fails", async () => {
    const payload = Buffer.from("recoverable purge bytes");
    const stored = await service.store(
      { originalname: "purge.txt", mimetype: "text/plain", buffer: payload },
      { path: "", originalName: "purge.txt", mimeType: "text/plain", size: payload.length, sha256: "b".repeat(64) },
    );
    const staged = await service.stagePurge(stored.id, stored.storagePath);
    await expect(stat(stored.finalPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(staged.stagedPath)).resolves.toEqual(payload);
    await service.restoreStagedPurge(staged.originalPath, staged.stagedPath);
    await expect(readFile(stored.finalPath)).resolves.toEqual(payload);
    expect(await readdir(service.purgeRoot)).toEqual([]);
  });

  it("accepts only the exact generated storage path for a staged purge", async () => {
    const stored = await service.store(
      { originalname: "strict.txt", mimetype: "text/plain", buffer: Buffer.from("strict") },
      { path: "", originalName: "strict.txt", mimeType: "text/plain", size: 6, sha256: "d".repeat(64) },
    );
    await expect(service.stagePurge(stored.id, `../${stored.storagePath}`)).rejects.toMatchObject({ response: { code: "ATTACHMENT_NOT_FOUND" } });
  });

  it("rejects symlinked staged bytes and ignores malformed manifests", async () => {
    const stored = await service.store(
      { originalname: "symlink.txt", mimetype: "text/plain", buffer: Buffer.from("symlink") },
      { path: "", originalName: "symlink.txt", mimeType: "text/plain", size: 7, sha256: "e".repeat(64) },
    );
    const staged = await service.stagePurge(stored.id, stored.storagePath);
    await unlink(staged.stagedPath);
    await symlink("/etc/hosts", staged.stagedPath);
    await expect(service.restoreStagedPurge(staged.originalPath, staged.stagedPath)).rejects.toMatchObject({ response: { code: "ATTACHMENT_NOT_FOUND" } });
    await unlink(staged.stagedPath);
    await unlink(`${staged.stagedPath.slice(0, -".purge".length)}.json`);

    const malformedId = randomUUID();
    await writeFile(join(service.purgeRoot, `${malformedId}.${randomUUID()}.json`), JSON.stringify({ attachmentId: malformedId, storagePath: "../escape" }));
    await expect(service.reconcileStagedPurges(new Set())).resolves.toBeUndefined();
  });

  it("reconciles pre-commit and post-commit crash states using server manifests", async () => {
    const makeStored = (label: string) => service.store(
      { originalname: `${label}.txt`, mimetype: "text/plain", buffer: Buffer.from(label) },
      { path: "", originalName: `${label}.txt`, mimeType: "text/plain", size: label.length, sha256: "c".repeat(64) },
    );
    const preCommit = await makeStored("pre-commit");
    const preStage = await service.stagePurge(preCommit.id, preCommit.storagePath);
    await service.reconcileStagedPurges(new Set([preCommit.id]));
    await expect(readFile(preStage.originalPath, "utf8")).resolves.toBe("pre-commit");

    const postCommit = await makeStored("post-commit");
    const postStage = await service.stagePurge(postCommit.id, postCommit.storagePath);
    await service.reconcileStagedPurges(new Set());
    await expect(stat(postStage.stagedPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(postStage.originalPath)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readdir(service.purgeRoot)).toEqual([]);
  });
});
