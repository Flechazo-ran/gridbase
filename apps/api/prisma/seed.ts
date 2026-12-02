import { resolve } from "node:path";

import { PrismaPg } from "@prisma/adapter-pg";
import { config as loadEnv } from "dotenv";

import { PrismaClient } from "../src/generated/prisma/client";
import {
  bootstrapDefaultAdmin,
} from "../src/modules/auth/admin-bootstrap";

loadEnv({ path: resolve(__dirname, "../../../.env"), quiet: true });

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL is required");
}

async function main(): Promise<void> {
  const prisma = new PrismaClient({ adapter: new PrismaPg(connectionString) });

  try {
    const result = await bootstrapDefaultAdmin(prisma);
    console.log(
      result === "created"
        ? "Default administrator created."
        : "Administrator already exists; unchanged.",
    );
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((error: unknown) => {
  console.error(
    "Initial administrator seed failed:",
    error instanceof Error ? error.message : "Unknown error",
  );
  process.exitCode = 1;
});
