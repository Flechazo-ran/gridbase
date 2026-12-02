import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { resolveBackupIdentity } from "../backup/backup-identity.mjs";
import { resolveSourceVersion } from "./source-version.mjs";

const execFileAsync = promisify(execFile);
const releaseCommit = "0123456789abcdef0123456789abcdef01234567";
const releaseImageTag = releaseCommit.slice(0, 12);

async function temporaryDirectory(t) {
  const directory = await mkdtemp(path.join(tmpdir(), "internal-multitable-source-version-"));
  t.after(async () => await rm(directory, { recursive: true, force: true }));
  return directory;
}

async function writeSourceInfo(directory, sourceInfo) {
  await writeFile(path.join(directory, "source-info.json"), `${JSON.stringify(sourceInfo, null, 2)}\n`);
}

test("Git working tree HEAD is authoritative even when source-info.json exists", async (t) => {
  const directory = await temporaryDirectory(t);
  await writeSourceInfo(directory, { commit: releaseCommit, imageTag: releaseImageTag });
  await execFileAsync("git", ["init", directory]);
  await execFileAsync("git", ["-C", directory, "config", "user.name", "Release Version Test"]);
  await execFileAsync("git", ["-C", directory, "config", "user.email", "release-version@example.invalid"]);
  await execFileAsync("git", ["-C", directory, "add", "source-info.json"]);
  await execFileAsync("git", ["-C", directory, "commit", "-m", "test fixture"]);
  const expectedCommit = (await execFileAsync("git", ["-C", directory, "rev-parse", "HEAD"])).stdout.trim();

  const version = await resolveSourceVersion(directory);
  assert.deepEqual(version, {
    commit: expectedCommit,
    imageTag: expectedCommit.slice(0, 12),
    source: "git",
  });

  const identity = await resolveBackupIdentity(directory, new Date("2026-08-26T01:23:45.000Z"));
  assert.equal(identity.appGitCommit, expectedCommit);
  assert.equal(identity.backupId, `20260826-012345-${expectedCommit.slice(0, 12)}`);
});

test("release package resolves commit and imageTag from source-info.json", async (t) => {
  const directory = await temporaryDirectory(t);
  await writeSourceInfo(directory, { commit: releaseCommit, imageTag: releaseImageTag });

  const version = await resolveSourceVersion(directory);
  assert.deepEqual(version, {
    commit: releaseCommit,
    imageTag: releaseImageTag,
    source: "source-info",
  });

  const identity = await resolveBackupIdentity(directory, new Date("2026-08-26T01:23:45.000Z"));
  assert.equal(identity.appGitCommit, releaseCommit);
  assert.equal(identity.backupId, `20260826-012345-${releaseImageTag}`);
});

test("release package rejects an invalid commit", async (t) => {
  const directory = await temporaryDirectory(t);
  await writeSourceInfo(directory, { commit: "not-a-commit", imageTag: "0123456789ab" });
  await assert.rejects(resolveSourceVersion(directory), /commit must be a 40-character lowercase Git SHA/);
});

test("release package rejects an imageTag that disagrees with commit", async (t) => {
  const directory = await temporaryDirectory(t);
  await writeSourceInfo(directory, { commit: releaseCommit, imageTag: "ffffffffffff" });
  await assert.rejects(resolveSourceVersion(directory), /imageTag must equal the first 12 characters of commit/);
});

test("release package rejects missing source-info.json", async (t) => {
  const directory = await temporaryDirectory(t);
  await mkdir(path.join(directory, "scripts"));
  await assert.rejects(resolveSourceVersion(directory), /source-info\.json was not found/);
});
