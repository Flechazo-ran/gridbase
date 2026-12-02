#!/usr/bin/env node
import { closeSync, openSync } from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

const [service, root, logFile] = process.argv.slice(2);
const scripts = { api: "dev:api", web: "dev:web" };

if (!scripts[service] || !root || !logFile) {
  console.error("usage: spawn-service.mjs api|web <project-root> <log-file>");
  process.exit(2);
}

const resolvedRoot = path.resolve(root);
const log = openSync(path.resolve(logFile), "a", 0o600);
const child = spawn("pnpm", [scripts[service]], {
  cwd: resolvedRoot,
  detached: true,
  // Local services are detached and therefore have no interactive TTY for pnpm prompts.
  env: { ...process.env, CI: "true" },
  stdio: ["ignore", log, log],
});

child.once("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.once("spawn", () => {
  console.log(child.pid);
  closeSync(log);
  child.unref();
});
