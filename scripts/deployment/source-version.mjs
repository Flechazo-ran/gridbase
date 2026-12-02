#!/usr/bin/env node
import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const fullCommitPattern = /^[0-9a-f]{40}$/;
const imageTagPattern = /^[0-9a-f]{12}$/;

async function exists(candidate) {
  return await lstat(candidate).then(() => true, (error) => {
    if (error.code === "ENOENT") return false;
    throw error;
  });
}

function assertCommit(commit, source) {
  if (!fullCommitPattern.test(commit)) {
    throw new Error(`${source} commit must be a 40-character lowercase Git SHA`);
  }
}

function assertImageTag(imageTag, commit, source) {
  if (!imageTagPattern.test(imageTag)) {
    throw new Error(`${source} imageTag must be a 12-character lowercase Git SHA prefix`);
  }
  if (imageTag !== commit.slice(0, 12)) {
    throw new Error(`${source} imageTag must equal the first 12 characters of commit`);
  }
}

async function gitHead(sourceRoot) {
  let stdout;
  try {
    ({ stdout } = await execFileAsync("git", ["-C", sourceRoot, "rev-parse", "HEAD"], {
      encoding: "utf8",
    }));
  } catch (error) {
    const detail = error.stderr?.trim() || error.message;
    throw new Error(`git rev-parse HEAD failed for ${sourceRoot}: ${detail}`);
  }
  const commit = stdout.trim();
  assertCommit(commit, "Git HEAD");
  return { commit, imageTag: commit.slice(0, 12), source: "git" };
}

async function releaseSourceInfo(sourceRoot) {
  const sourceInfoPath = path.join(sourceRoot, "source-info.json");
  let sourceInfo;
  try {
    sourceInfo = JSON.parse(await readFile(sourceInfoPath, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new Error(`.git is absent and source-info.json was not found: ${sourceInfoPath}`);
    }
    if (error instanceof SyntaxError) {
      throw new Error(`source-info.json is not valid JSON: ${sourceInfoPath}`);
    }
    throw error;
  }

  if (!sourceInfo || typeof sourceInfo !== "object" || Array.isArray(sourceInfo)) {
    throw new Error(`source-info.json must contain a JSON object: ${sourceInfoPath}`);
  }
  const commit = sourceInfo.commit;
  const imageTag = sourceInfo.imageTag;
  assertCommit(commit, "source-info.json");
  assertImageTag(imageTag, commit, "source-info.json");
  return { commit, imageTag, source: "source-info" };
}

export async function resolveSourceVersion(sourceRoot) {
  const resolvedRoot = path.resolve(sourceRoot);
  if (await exists(path.join(resolvedRoot, ".git"))) return await gitHead(resolvedRoot);
  return await releaseSourceInfo(resolvedRoot);
}

async function main() {
  const sourceRoot = process.argv[2] ?? process.cwd();
  const format = process.argv[3] ?? "json";
  const version = await resolveSourceVersion(sourceRoot);
  if (format === "image-tag") console.log(version.imageTag);
  else if (format === "commit") console.log(version.commit);
  else if (format === "json") console.log(JSON.stringify(version));
  else throw new Error(`unknown output format: ${format}`);
}

const invokedPath = process.argv[1] ? realpathSync(process.argv[1]) : null;
if (invokedPath === realpathSync(fileURLToPath(import.meta.url))) {
  main().catch((error) => {
    console.error(`SOURCE_VERSION_ERROR: ${error.message}`);
    process.exitCode = 1;
  });
}
