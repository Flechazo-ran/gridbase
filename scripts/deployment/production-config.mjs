#!/usr/bin/env node

import { fileURLToPath } from "node:url";
import path from "node:path";

function fail(message) {
  const error = new Error(message);
  error.code = "PRODUCTION_CONFIG_INVALID";
  throw error;
}

function environmentValue(environment, key) {
  if (!environment) return undefined;
  if (!Array.isArray(environment)) return environment[key];
  const entry = environment.find((item) => typeof item === "string" && item.startsWith(`${key}=`));
  return entry?.slice(key.length + 1);
}

function databaseFromUrl(value, label) {
  if (!value) return undefined;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    fail(`${label} is not a valid database URL`);
  }
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  if (!database) fail(`${label} does not contain a database name`);
  return database;
}

function assertDatabaseName(value, label) {
  if (!value || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) fail(`${label} is not a safe PostgreSQL identifier`);
  return value;
}

export function resolveProductionConfig(config) {
  const postgres = config?.services?.postgres;
  const api = config?.services?.api;
  if (!postgres || !api) fail("Compose must define postgres and api services");

  const configuredDatabase = environmentValue(postgres.environment, "POSTGRES_DB");
  const apiDatabase = databaseFromUrl(environmentValue(api.environment, "DATABASE_URL"), "api DATABASE_URL");
  const candidates = [configuredDatabase, apiDatabase].filter(Boolean);
  if (candidates.length === 0) fail("production database could not be resolved from Compose configuration");
  if (new Set(candidates).size !== 1) fail(`production database mismatch: ${candidates.join(", ")}`);
  const database = assertDatabaseName(candidates[0], "production database");

  const attachmentMount = (api.volumes ?? []).find((mount) => {
    if (typeof mount === "string") return mount.endsWith(":/data/attachments");
    return mount?.target === "/data/attachments";
  });
  if (!attachmentMount) fail("api service does not mount /data/attachments");
  const logicalVolume = typeof attachmentMount === "string"
    ? attachmentMount.slice(0, attachmentMount.lastIndexOf(":/data/attachments"))
    : attachmentMount.source;
  if (!logicalVolume) fail("api attachment mount has no volume source");
  const volume = config.volumes?.[logicalVolume]?.name ?? logicalVolume;
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]+$/.test(volume)) fail("production attachment volume name is invalid");

  return { database, attachmentVolume: volume };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const mode = process.argv[2] ?? "database";
  let input = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) input += chunk;
  try {
    const result = resolveProductionConfig(JSON.parse(input));
    if (mode === "database") process.stdout.write(`${result.database}\n`);
    else if (mode === "attachment-volume") process.stdout.write(`${result.attachmentVolume}\n`);
    else if (mode === "json") process.stdout.write(`${JSON.stringify(result)}\n`);
    else fail(`unknown output mode: ${mode}`);
  } catch (error) {
    console.error(`PRODUCTION_CONFIG_ERROR: ${error.message}`);
    process.exitCode = 1;
  }
}
