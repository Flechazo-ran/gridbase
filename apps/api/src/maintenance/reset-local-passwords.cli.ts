import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

import { PrismaPg } from "@prisma/adapter-pg";
import { config as loadEnv } from "dotenv";

import { PrismaClient } from "../generated/prisma/client";
import {
  assertSafeLocalPasswordResetTarget,
  resetLocalPasswords,
} from "./local-password-reset";

const projectRoot = resolve(__dirname, "../../../..");
loadEnv({ path: resolve(projectRoot, ".env"), quiet: true });

function verifyLocalDockerTarget(databaseUrl: string | undefined): boolean {
  if (!databaseUrl) return false;
  let expectedPort: string;
  try {
    expectedPort = new URL(databaseUrl).port || "5432";
  } catch {
    return false;
  }
  try {
    const raw = execFileSync(
      "docker",
      ["inspect", "internal-multitable-postgres-dev", "--format", "{{json .}}"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    const inspected = JSON.parse(raw) as {
      Config?: { Labels?: Record<string, string> };
      NetworkSettings?: { Ports?: Record<string, Array<{ HostPort?: string }> | null> };
      State?: { Running?: boolean };
    };
    const labels = inspected.Config?.Labels ?? {};
    const ports = inspected.NetworkSettings?.Ports?.["5432/tcp"] ?? [];
    return inspected.State?.Running === true
      && labels["com.docker.compose.project"] === "internal-multitable-dev"
      && labels["com.docker.compose.service"] === "postgres"
      && resolve(labels["com.docker.compose.project.working_dir"] ?? "") === projectRoot
      && ports.some((port) => port.HostPort === expectedPort);
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  assertSafeLocalPasswordResetTarget({
    databaseUrl,
    dockerTargetVerified: verifyLocalDockerTarget(databaseUrl),
    nodeEnv: process.env.NODE_ENV,
  });

  const prisma = new PrismaClient({ adapter: new PrismaPg(databaseUrl!) });
  try {
    const databaseIdentity = await prisma.$queryRaw<Array<{ database: string }>>`
      SELECT current_database() AS database
    `;
    if (databaseIdentity[0]?.database !== "internal_multitable") {
      throw new Error("BLOCKED_UNSAFE_PASSWORD_RESET_TARGET: connected database identity mismatch");
    }
    const results = await resetLocalPasswords(prisma);
    console.log("username | password reset status");
    for (const result of results) console.log(`${result.username} | ${result.status}`);
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "LOCAL_PASSWORD_RESET_FAILED");
  process.exitCode = 1;
});
