#!/usr/bin/env node
import crypto from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, lstat, rm, writeFile, rename } from "node:fs/promises";
import { once } from "node:events";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolveBackupIdentity } from "./backup-identity.mjs";
import { assertRestorableTargetDatabase } from "./restore-policy.mjs";

const root = path.resolve(process.cwd());
const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const backupFormat = "internal-multitable-backup-v1";
const backupRoot = path.resolve(process.env.BACKUP_ROOT ?? path.join(root, "private/backups/production"));
const pgContainer = process.env.BACKUP_DATABASE_CONTAINER ?? "internal-multitable-postgres-dev";
const databaseUser = process.env.BACKUP_DATABASE_USER ?? process.env.POSTGRES_USER ?? "internal_multitable";
const databaseName = process.env.BACKUP_DATABASE_NAME ?? process.env.POSTGRES_DB ?? "internal_multitable";
const attachmentRoot = path.resolve(process.env.BACKUP_ATTACHMENT_ROOT ?? path.join(root, "storage/attachments"));
const attachmentVolume = process.env.BACKUP_ATTACHMENT_VOLUME;
const utilityImage = process.env.BACKUP_UTILITY_IMAGE ?? "postgres:18.3-bookworm";

// BSD tar otherwise serializes macOS metadata as AppleDouble files that Linux
// sees as extra attachment entries after transfer.
if (process.platform === "darwin") process.env.COPYFILE_DISABLE = "1";

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function assertIdentifier(value, name) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) fail("BACKUP_INVALID_IDENTIFIER", `${name} is not a safe PostgreSQL identifier`);
}

function assertInside(candidate, parent) {
  const relative = path.relative(parent, candidate);
  if (relative.startsWith("..") || path.isAbsolute(relative)) fail("BACKUP_PATH_OUTSIDE_ROOT", candidate);
}

async function run(command, args, options = {}) {
  return await new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, env: process.env, stdio: [options.stdin ? "pipe" : "ignore", options.stdout ?? "pipe", "pipe"] });
    const chunks = [];
    const errors = [];
    if (options.stdin) options.stdin.pipe(child.stdin);
    if (child.stdout) child.stdout.on("data", (chunk) => { if (options.stdoutFile) options.stdoutFile.write(chunk); else chunks.push(chunk); });
    child.stderr.on("data", (chunk) => errors.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      const finish = async () => {
        if (options.stdoutFile) {
          options.stdoutFile.end();
          if (!options.stdoutFile.writableFinished) await once(options.stdoutFile, "finish");
        }
        if (code !== 0) reject(new Error(`${command} ${args.join(" ")} failed (${code}): ${Buffer.concat(errors).toString().trim()}`));
        else resolve(Buffer.concat(chunks).toString());
      };
      void finish().catch(reject);
    });
  });
}

async function sha256(file) {
  return await new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = createReadStream(file);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

async function walk(directory) {
  const result = [];
  let entries;
  try { entries = await readdir(directory, { withFileTypes: true }); } catch (error) {
    if (error.code === "ENOENT") return result;
    throw error;
  }
  for (const entry of entries) {
    const full = path.join(directory, entry.name);
    const info = await lstat(full);
    if (info.isSymbolicLink()) fail("BACKUP_SYMLINK_REJECTED", full);
    if (entry.name === ".tmp") continue;
    if (info.isDirectory()) result.push(...await walk(full));
    else if (info.isFile()) result.push(full);
    else fail("BACKUP_UNSUPPORTED_FILE", full);
  }
  return result;
}

async function sql(db, statement) {
  return (await run("docker", ["exec", "-i", pgContainer, "psql", "-At", "-U", databaseUser, "-d", db, "-c", statement])).trim();
}

async function databaseExists(db) {
  const result = await sql("postgres", `SELECT 1 FROM pg_database WHERE datname='${db.replaceAll("'", "''")}'`);
  return result === "1";
}

async function databaseCounts(db) {
  const statement = `SELECT json_build_object(
    'records', (SELECT count(*) FROM records),
    'activeRecords', (SELECT count(*) FROM records WHERE deleted_at IS NULL),
    'deletedRecords', (SELECT count(*) FROM records WHERE deleted_at IS NOT NULL),
    'attachments', (SELECT count(*) FROM attachments),
    'activeAttachmentLinks', (SELECT count(*) FROM record_attachments WHERE deleted_at IS NULL),
    'contracts', (SELECT count(*) FROM records r JOIN data_tables t ON t.id=r.table_id WHERE t.name IN ('客户合同信息表', '客户合同信息总表') AND t.deleted_at IS NULL AND r.deleted_at IS NULL),
    'standards', (SELECT count(*) FROM records r JOIN data_tables t ON t.id=r.table_id WHERE t.name='标准库' AND t.deleted_at IS NULL AND r.deleted_at IS NULL),
    'units', (SELECT count(*) FROM records r JOIN data_tables t ON t.id=r.table_id WHERE t.name IN ('单位基础库', '单位信息库') AND t.deleted_at IS NULL AND r.deleted_at IS NULL),
    'participants', (SELECT count(*) FROM record_relations rr JOIN data_fields f ON f.id=rr.source_field_id JOIN data_tables t ON t.id=f.table_id WHERE f.name='参编单位' AND t.name='标准库' AND rr.deleted_at IS NULL),
    'participantImports', (SELECT count(*) FROM records r JOIN data_tables t ON t.id=r.table_id WHERE t.name='参编名单导入表' AND t.deleted_at IS NULL AND r.deleted_at IS NULL),
    'relations', (SELECT count(*) FROM record_relations WHERE deleted_at IS NULL),
    'migrationSummary', (SELECT count(*) FROM audit_logs WHERE metadata->>'eventType'='LEGACY_MIGRATION_COMMITTED'),
    'schemaMigrations', (SELECT count(*) FROM _prisma_migrations)
  )::text`;
  return JSON.parse(await sql(db, statement));
}

async function archiveAttachments(destination) {
  if (attachmentVolume) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]+$/.test(attachmentVolume)) fail("BACKUP_VOLUME_INVALID", attachmentVolume);
    const listing = await run("docker", ["run", "--rm", "--mount", `type=volume,src=${attachmentVolume},dst=/source,readonly`, utilityImage, "find", "/source", "-type", "l", "-print"]);
    if (listing.trim()) fail("BACKUP_SYMLINK_REJECTED", listing.trim());
    const output = (await import("node:fs")).createWriteStream(destination, { mode: 0o600 });
    await run("docker", ["run", "--rm", "--mount", `type=volume,src=${attachmentVolume},dst=/source,readonly`, utilityImage, "tar", "--exclude=./.tmp", "--exclude=./.purge", "-czf", "-", "-C", "/source", "."], { stdoutFile: output });
    if (!output.writableFinished) await once(output, "finish");
  } else {
  await mkdir(attachmentRoot, { recursive: true, mode: 0o700 });
  await walk(attachmentRoot);
  await run("tar", ["--exclude=./.tmp", "--exclude=./.purge", "-czf", destination, "-C", attachmentRoot, "."]);
  }
  const entries = (await run("tar", ["-tzf", destination])).split("\n").filter(Boolean);
  for (const entry of entries) {
    const normalized = entry.replace(/^\.\//, "");
    if (normalized && (normalized.startsWith("/") || normalized.split("/").includes("..") || normalized.includes("\\"))) fail("BACKUP_ARCHIVE_UNSAFE", entry);
  }
  return entries.filter((entry) => !entry.endsWith("/") && entry !== ".").length;
}

async function createBackup() {
  assertIdentifier(databaseName, "database");
  assertIdentifier(databaseUser, "database user");
  await mkdir(backupRoot, { recursive: true, mode: 0o700 });
  const identity = await resolveBackupIdentity(sourceRoot);
  const gitCommit = identity.appGitCommit;
  const id = identity.backupId;
  const temporary = await mkdtemp(path.join(backupRoot, ".backup-"));
  const bundle = path.join(backupRoot, `backup-${id}`);
  try {
    const dumpPath = path.join(temporary, "database.dump");
    const dump = await run("docker", ["exec", "-i", pgContainer, "pg_dump", "--format=custom", "--no-owner", "--no-acl", "--username", databaseUser, "--dbname", databaseName], { stdoutFile: (await import("node:fs")).createWriteStream(dumpPath, { mode: 0o600 }) });
    void dump;
    const attachmentPath = path.join(temporary, "attachments.tar.gz");
    const fileCount = await archiveAttachments(attachmentPath);
    await chmod(dumpPath, 0o600);
    await chmod(attachmentPath, 0o600);
    const counts = await databaseCounts(databaseName);
    const manifest = {
      format: backupFormat,
      backupFormatVersion: 1,
      backupId: id,
      createdAt: new Date().toISOString(),
      appGitCommit: gitCommit,
      database: { name: databaseName, user: databaseUser, dumpFile: "database.dump" },
      attachments: { archiveFile: "attachments.tar.gz", source: attachmentVolume ? "DOCKER_VOLUME" : "FILE_STORAGE_ROOT", fileCount },
      components: {
        databaseDump: { file: "database.dump", sha256: await sha256(dumpPath) },
        attachmentArchive: { file: "attachments.tar.gz", sha256: await sha256(attachmentPath) },
      },
      counts,
      schema: { migrationCount: counts.schemaMigrations },
    };
    const manifestPath = path.join(temporary, "manifest.json");
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
    const checksums = `${manifest.components.databaseDump.sha256}  database.dump\n${manifest.components.attachmentArchive.sha256}  attachments.tar.gz\n${await sha256(manifestPath)}  manifest.json\n`;
    await writeFile(path.join(temporary, "checksums.sha256"), checksums, { mode: 0o600 });
    await chmod(temporary, 0o700);
    await rename(temporary, bundle);
    await verifyBackup(bundle);
    console.log(JSON.stringify({ status: "PASS", bundle, manifest: path.join(bundle, "manifest.json"), counts }, null, 2));
  } catch (error) {
    await rm(temporary, { recursive: true, force: true });
    throw error;
  }
}

async function safeArchiveEntries(archive) {
  const entries = (await run("tar", ["-tzf", archive])).split("\n").filter(Boolean);
  for (const entry of entries) {
    const normalized = entry.replace(/^\.\//, "");
    if (normalized.startsWith("/") || normalized.split("/").includes("..") || normalized.includes("\\")) fail("BACKUP_ARCHIVE_UNSAFE", entry);
  }
  const listing = await run("tar", ["-tvzf", archive]);
  for (const line of listing.split("\n")) if (/^[lh]/.test(line)) fail("BACKUP_ARCHIVE_LINK_REJECTED", line);
  return entries;
}

async function verifyBackup(bundle) {
  const resolved = path.resolve(bundle);
  assertInside(resolved, backupRoot);
  const manifestPath = path.join(resolved, "manifest.json");
  const checksumPath = path.join(resolved, "checksums.sha256");
  const dumpPath = path.join(resolved, "database.dump");
  const archivePath = path.join(resolved, "attachments.tar.gz");
  for (const file of [manifestPath, checksumPath, dumpPath, archivePath]) {
    const info = await lstat(file).catch(() => null);
    if (!info || !info.isFile()) fail("BACKUP_REQUIRED_FILE_MISSING", file);
  }
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const currentManifest = manifest.format === backupFormat && /^\d{8}-\d{6}-[a-f0-9]{12}$/.test(manifest.backupId ?? "");
  const legacyManifest = /^internal-multitable-phase\d+-backup-v1$/.test(manifest.format ?? "") && /^phase\d+-/.test(manifest.backupId ?? "");
  if ((!currentManifest && !legacyManifest) || manifest.backupFormatVersion !== 1 || !manifest.components) fail("BACKUP_MANIFEST_INVALID", "unsupported manifest schema");
  if (!Number.isInteger(manifest.attachments?.fileCount) || !/^[a-f0-9]{64}$/.test(manifest.components.databaseDump?.sha256 ?? "") || !/^[a-f0-9]{64}$/.test(manifest.components.attachmentArchive?.sha256 ?? "")) fail("BACKUP_MANIFEST_INVALID", "missing component metadata");
  const manifestText = JSON.stringify(manifest);
  if (/(password|secret|token|session_cookie)/i.test(manifestText)) fail("BACKUP_MANIFEST_SECRET", "manifest contains a prohibited secret-like key");
  for (const file of [resolved, manifestPath, checksumPath, dumpPath, archivePath]) {
    const mode = (await lstat(file)).mode & 0o777;
    if (file === resolved ? mode !== 0o700 : (mode & 0o077) !== 0) fail("BACKUP_PERMISSIONS_INVALID", file);
  }
  const checksums = (await readFile(checksumPath, "utf8")).trim().split("\n");
  const expected = new Map(checksums.map((line) => { const match = line.match(/^([a-f0-9]{64})\s{2}(.+)$/); if (!match) fail("BACKUP_CHECKSUM_INVALID", line); return [match[2], match[1]]; }));
  for (const file of ["database.dump", "attachments.tar.gz", "manifest.json"]) {
    const actual = await sha256(path.join(resolved, file));
    if (expected.get(file) !== actual) fail("BACKUP_CHECKSUM_MISMATCH", file);
  }
  const entries = await safeArchiveEntries(archivePath);
  const actualFiles = entries.filter((entry) => !entry.endsWith("/") && entry !== ".").length;
  if (Number(manifest.attachments?.fileCount) !== actualFiles) fail("BACKUP_FILE_COUNT_MISMATCH", `${manifest.attachments?.fileCount} != ${actualFiles}`);
  await new Promise((resolve, reject) => {
    const child = spawn("docker", ["exec", "-i", pgContainer, "pg_restore", "--list"], { stdio: ["pipe", "ignore", "pipe"] });
    const errors = []; child.stderr.on("data", (chunk) => errors.push(chunk));
    createReadStream(dumpPath).pipe(child.stdin);
    child.on("close", (code) => code === 0 ? resolve() : reject(new Error(`pg_restore --list failed: ${Buffer.concat(errors).toString().trim()}`)));
    child.on("error", reject);
  });
  await writeFile(path.join(resolved, "verification.json"), `${JSON.stringify({ verifiedAt: new Date().toISOString(), backupId: manifest.backupId, status: "PASS" }, null, 2)}\n`, { mode: 0o600 });
  return manifest;
}

async function clearAttachmentVolume(volume) {
  const mount = `type=volume,src=${volume},dst=/target`;
  await run("docker", [
    "run", "--rm", "--user", "0:0", "--mount", mount, utilityImage,
    "sh", "-c", "find /target -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +",
  ]);
}

async function prepareEmptyAttachmentVolume(volume, replaceExisting = false) {
  const mount = `type=volume,src=${volume},dst=/target`;
  if (replaceExisting) {
    return;
  }
  const topLevel = (await run("docker", [
    "run", "--rm", "--user", "0:0", "--mount", mount, utilityImage,
    "find", "/target", "-mindepth", "1", "-maxdepth", "1", "-printf", "%f\t%y\n",
  ])).trim();
  const entries = topLevel ? topLevel.split("\n").map((line) => {
    const [name, type] = line.split("\t");
    return { name, type };
  }) : [];
  const initializationDirectories = new Set([".tmp", ".purge"]);
  for (const entry of entries) {
    if (!initializationDirectories.has(entry.name)) {
      fail("RESTORE_TARGET_NOT_EMPTY", `docker-volume:${volume}; unexpected entry: ${entry.name}`);
    }
    if (entry.type !== "d") {
      fail("RESTORE_TARGET_NOT_EMPTY", `docker-volume:${volume}; initialization entry is not a directory: ${entry.name}`);
    }
  }
  for (const entry of entries) {
    const nonDirectory = (await run("docker", [
      "run", "--rm", "--user", "0:0", "--mount", mount, utilityImage,
      "find", `/target/${entry.name}`, "-mindepth", "1", "!", "-type", "d", "-print", "-quit",
    ])).trim();
    if (nonDirectory) {
      fail("RESTORE_TARGET_NOT_EMPTY", `docker-volume:${volume}; initialization directory contains a real file: ${nonDirectory}`);
    }
    // Keep the standard runtime directories available after a successful restore.
  }
  const remaining = (await run("docker", [
    "run", "--rm", "--user", "0:0", "--mount", mount, utilityImage,
    "find", "/target", "-mindepth", "1", "-maxdepth", "1", "-printf", "%f\t%y\n",
  ])).trim();
  for (const line of remaining ? remaining.split("\n") : []) {
    const [name, type] = line.split("\t");
    if (!initializationDirectories.has(name) || type !== "d") fail("RESTORE_TARGET_NOT_EMPTY", `docker-volume:${volume}; residual entry: ${line}`);
  }
}

async function restoreBackup(bundle) {
  const manifest = await verifyBackup(bundle);
  const confirmation = process.env.RESTORE_CONFIRMATION;
  if (confirmation !== manifest.backupId) fail("RESTORE_CONFIRMATION_REQUIRED", "RESTORE_CONFIRMATION must exactly match backupId");
  const replaceExisting = process.env.RESTORE_REPLACE_EXISTING === manifest.backupId;
  const targetDb = process.env.RESTORE_TARGET_DB;
  const targetAttachmentVolume = process.env.RESTORE_TARGET_ATTACHMENT_VOLUME?.trim();
  const explicitAttachmentRoot = process.env.RESTORE_TARGET_ATTACHMENT_ROOT?.trim();
  if (targetAttachmentVolume && explicitAttachmentRoot) fail("RESTORE_ATTACHMENT_TARGET_INVALID", "set either RESTORE_TARGET_ATTACHMENT_VOLUME or RESTORE_TARGET_ATTACHMENT_ROOT, not both");
  if (targetAttachmentVolume && !/^[A-Za-z0-9][A-Za-z0-9_.-]+$/.test(targetAttachmentVolume)) fail("RESTORE_ATTACHMENT_TARGET_INVALID", "Docker volume name is invalid");
  const restoreTargetRoot = path.join(root, "private/restore-targets");
  const generatedAttachmentRoot = path.join(restoreTargetRoot, `${manifest.backupId}-${process.pid}-${Date.now()}`);
  const targetAttachments = targetAttachmentVolume
    ? null
    : path.resolve(explicitAttachmentRoot || generatedAttachmentRoot);
  const generatedAttachmentTarget = !targetAttachmentVolume && !explicitAttachmentRoot;
  if (generatedAttachmentTarget) assertInside(targetAttachments, restoreTargetRoot);
  if (!targetDb) fail("RESTORE_TARGET_REQUIRED", "RESTORE_TARGET_DB is required");
  try {
    assertRestorableTargetDatabase(targetDb);
  } catch (error) {
    fail(error.code ?? "RESTORE_TARGET_INVALID", error.message);
  }

  try {
    if (targetAttachmentVolume) {
      const existingVolumes = (await run("docker", ["volume", "ls", "--quiet", "--filter", `name=^${targetAttachmentVolume}$`])).trim().split("\n").filter(Boolean);
      if (!existingVolumes.includes(targetAttachmentVolume)) await run("docker", ["volume", "create", targetAttachmentVolume]);
      await prepareEmptyAttachmentVolume(targetAttachmentVolume, replaceExisting);
    } else {
      const targetInfo = await lstat(targetAttachments).catch(() => null);
      if (targetInfo) {
        if (targetInfo.isSymbolicLink() || !targetInfo.isDirectory()) fail("RESTORE_ATTACHMENT_TARGET_INVALID", targetAttachments);
        if ((await readdir(targetAttachments)).length > 0) fail("RESTORE_TARGET_NOT_EMPTY", targetAttachments);
      } else await mkdir(targetAttachments, { recursive: true, mode: 0o700 });
    }

    if (await databaseExists(targetDb)) {
      const tables = Number(await sql(targetDb, "SELECT count(*) FROM pg_class WHERE relkind='r' AND relnamespace=(SELECT oid FROM pg_namespace WHERE nspname='public')"));
      if (tables > 0) {
        if (!replaceExisting) fail("RESTORE_TARGET_NOT_EMPTY", targetDb);
        await run("docker", ["exec", pgContainer, "dropdb", "--force", "-U", databaseUser, targetDb]);
        await run("docker", ["exec", pgContainer, "createdb", "-U", databaseUser, targetDb]);
      }
    } else {
      await run("docker", ["exec", pgContainer, "createdb", "-U", databaseUser, targetDb]);
    }
  } catch (error) {
    if (generatedAttachmentTarget) await rm(targetAttachments, { recursive: true, force: true });
    throw error;
  }
  await mkdir(backupRoot, { recursive: true, mode: 0o700 });
  const extractionRoot = path.join(backupRoot, ".restore-work");
  await mkdir(extractionRoot, { recursive: true, mode: 0o700 });
  const extraction = await mkdtemp(path.join(extractionRoot, `${manifest.backupId}-`));
  let restoreCompleted = false;
  try {
    await safeArchiveEntries(path.join(bundle, manifest.attachments.archiveFile));
    await run("tar", ["--no-same-owner", "--no-same-permissions", "-xzf", path.join(bundle, manifest.attachments.archiveFile), "-C", extraction]);
    await run("docker", ["exec", "-i", pgContainer, "pg_restore", "--exit-on-error", "--no-owner", "--no-acl", "--username", databaseUser, "--dbname", targetDb], { stdin: createReadStream(path.join(bundle, manifest.database.dumpFile)) });
    if (targetAttachmentVolume) {
      if (replaceExisting) {
        await clearAttachmentVolume(targetAttachmentVolume);
        await run("docker", ["run", "--rm", "--user", "0:0", "--mount", `type=volume,src=${targetAttachmentVolume},dst=/target`, utilityImage, "mkdir", "-p", "/target/.tmp", "/target/.purge"]);
      }
      await run("docker", ["run", "--rm", "--user", "0:0", "--mount", `type=bind,src=${extraction},dst=/source,readonly`, "--mount", `type=volume,src=${targetAttachmentVolume},dst=/target`, utilityImage, "cp", "-a", "/source/.", "/target/"]);
      await run("docker", ["run", "--rm", "--user", "0:0", "--mount", `type=volume,src=${targetAttachmentVolume},dst=/target`, utilityImage, "chown", "-R", "1001:1001", "/target"]);
    } else {
      await cp(extraction, targetAttachments, { recursive: true, force: false, errorOnExist: false });
    }
    const restoredCounts = await databaseCounts(targetDb);
    restoreCompleted = true;
    console.log(JSON.stringify({ status: "PASS", backupId: manifest.backupId, sourceDb: manifest.database?.name ?? null, targetDb, targetAttachments: targetAttachmentVolume ? `docker-volume:${targetAttachmentVolume}` : targetAttachments, counts: restoredCounts }, null, 2));
  } finally {
    await rm(extraction, { recursive: true, force: true });
    if (generatedAttachmentTarget && !restoreCompleted) await rm(targetAttachments, { recursive: true, force: true });
    if (targetAttachmentVolume && replaceExisting && !restoreCompleted) await clearAttachmentVolume(targetAttachmentVolume).catch(() => undefined);
  }
}

const [command, argument] = process.argv.slice(2);
try {
  if (command === "create") await createBackup();
  else if (command === "verify") await verifyBackup(argument ?? process.env.BACKUP_BUNDLE ?? "").then((manifest) => console.log(JSON.stringify({ status: "PASS", backupId: manifest.backupId }, null, 2)));
  else if (command === "restore") await restoreBackup(argument ?? process.env.BACKUP_BUNDLE ?? "");
  else fail("BACKUP_COMMAND_REQUIRED", "usage: backup-tool.mjs create|verify <bundle>|restore <bundle>");
} catch (error) {
  console.error(JSON.stringify({ status: "FAIL", code: error.code ?? "BACKUP_ERROR", message: error.message }, null, 2));
  process.exitCode = 1;
}
