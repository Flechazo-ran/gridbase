import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { ImportSessionService } from "./import-session.service";

function csvFile(originalname: string, mimetype = "text/csv") {
  const buffer = Buffer.from("name\nA\n");
  return { originalname, mimetype, size: buffer.length, buffer };
}

describe("ImportSessionService", () => {
  let directory: string;
  let service: ImportSessionService;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "import_export-session-"));
    process.env.IMPORT_TMP_DIR = directory;
    service = new ImportSessionService();
  });

  afterEach(async () => {
    await service.onModuleDestroy();
    delete process.env.IMPORT_TMP_DIR;
    await rm(directory, { recursive: true, force: true });
  });

  it("uses a random server filename and enforces owner/table binding", async () => {
    const session = await service.create(csvFile("../../secret.csv"), "user-a", "table-a");

    expect(path.dirname(session.storagePath)).toBe(directory);
    expect(path.basename(session.storagePath)).not.toContain("secret");
    expect(await readFile(session.storagePath, "utf8")).toBe("name\nA\n");
    await expect(service.get(session.id, "user-b", "table-a"))
      .rejects.toMatchObject({ response: { code: "IMPORT_SESSION_FORBIDDEN" } });
    await expect(service.get(session.id, "user-a", "table-b"))
      .rejects.toMatchObject({ response: { code: "IMPORT_SESSION_FORBIDDEN" } });
  });

  it.each([
    ["../../etc/passwd.csv", ".._.._etc_passwd.csv"],
    ["资料\u0000\u001f.csv", "资料__.csv"],
    ["导入数据.csv", "导入数据.csv"],
  ])("sanitizes the original filename metadata for %s", async (originalname, expected) => {
    const session = await service.create(csvFile(originalname), "user", "table");

    expect(path.dirname(session.storagePath)).toBe(directory);
    expect(session.originalFilename).toBe(expected);
    expect(path.basename(session.storagePath)).not.toContain(path.basename(originalname));
  });

  it("sanitizes Windows traversal and bounds long filenames", async () => {
    const xlsxBuffer = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
    const windowsSession = await service.create({
      originalname: "..\\..\\secret.xlsx",
      mimetype: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      size: xlsxBuffer.length,
      buffer: xlsxBuffer,
    }, "user", "table");
    const longSession = await service.create(csvFile(`${"a".repeat(300)}.csv`), "user", "table");

    expect(windowsSession.originalFilename).toBe(".._.._secret.xlsx");
    expect(path.dirname(windowsSession.storagePath)).toBe(directory);
    expect(longSession.originalFilename).toHaveLength(255);
  });

  it.each([
    ["input.csv", "image/png"],
    ["input.xlsx", "text/csv"],
  ])("rejects MIME types that do not match %s", async (originalname, mimetype) => {
    const buffer = originalname.endsWith(".xlsx")
      ? Buffer.from([0x50, 0x4b, 0x03, 0x04])
      : Buffer.from("name\nA\n");

    await expect(service.create({ originalname, mimetype, size: buffer.length, buffer }, "user", "table"))
      .rejects.toMatchObject({ response: { code: "IMPORT_FILE_TYPE_NOT_ALLOWED" } });
  });

  it("accepts conservative browser MIME fallbacks", async () => {
    await expect(service.create(csvFile("input.csv", "application/octet-stream"), "user", "table"))
      .resolves.toMatchObject({ fileType: "csv", mimeType: "application/octet-stream" });
    await expect(service.create(csvFile("input.csv", "text/csv; charset=utf-8"), "user", "table"))
      .resolves.toMatchObject({ fileType: "csv", mimeType: "text/csv" });
  });

  it("rejects extension, signature, binary CSV, and file size violations", async () => {
    await expect(service.create(csvFile("input.txt"), "user", "table"))
      .rejects.toMatchObject({ response: { code: "IMPORT_FILE_TYPE_NOT_ALLOWED" } });
    await expect(service.create({
      originalname: "input.xlsx",
      mimetype: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      size: 4,
      buffer: Buffer.from("text"),
    }, "user", "table")).rejects.toMatchObject({ response: { code: "IMPORT_FILE_INVALID" } });
    await expect(service.create({
      originalname: "input.csv",
      mimetype: "text/csv",
      size: 5,
      buffer: Buffer.from([0x61, 0x0a, 0x62, 0x0a, 0x00]),
    }, "user", "table")).rejects.toMatchObject({ response: { code: "IMPORT_FILE_INVALID" } });
    await expect(service.create({
      ...csvFile("input.csv"),
      size: 20 * 1024 * 1024 + 1,
    }, "user", "table")).rejects.toMatchObject({ response: { code: "IMPORT_FILE_TOO_LARGE" } });
  });

  it("invalidates a cancelled session", async () => {
    const session = await service.create({
      originalname: "data.csv",
      size: 4,
      buffer: Buffer.from("a\nb\n"),
    }, "user", "table");
    await service.cancel(session.id, "user", "table");
    await expect(service.get(session.id, "user", "table"))
      .rejects.toMatchObject({ response: { code: "IMPORT_SESSION_NOT_FOUND" } });
  });

  it("expires an owned session and removes its temporary file", async () => {
    const session = await service.create({
      originalname: "expired.csv",
      size: 4,
      buffer: Buffer.from("a\nb\n"),
    }, "user", "table");
    session.expiresAt = new Date(Date.now() - 1);

    await expect(service.get(session.id, "user", "table"))
      .rejects.toMatchObject({ response: { code: "IMPORT_SESSION_EXPIRED" } });
    await expect(access(session.storagePath)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
