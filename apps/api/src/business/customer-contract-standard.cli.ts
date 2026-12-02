import "../config/load-environment";

import { NestFactory } from "@nestjs/core";

import { AppModule } from "../app.module";
import { PrismaService } from "../database/prisma.service";
import { CustomerContractStandardConfigService } from "../modules/business/customer-contract-standard/business-config.service";

/** @deprecated Legacy Business configuration metadata migration only. Production startup uses business-bootstrap. */
async function main(): Promise<void> {
  const command = process.argv[2];
  if (command !== "apply" && command !== "verify") throw new Error("Usage: customer-contract-standard.cli.ts <apply|verify>");
  const app = await NestFactory.createApplicationContext(AppModule, { logger: false });
  try {
    const config = app.get(CustomerContractStandardConfigService);
    const status = command === "apply"
      ? await config.apply((await app.get(PrismaService).user.findFirstOrThrow({ where: { isAdmin: true, status: "active", deletedAt: null }, select: { id: true } })).id)
      : await config.verify();
    process.stdout.write(`${JSON.stringify(status, null, 2)}\n`);
    if (status.status !== "PASS") process.exitCode = 1;
  } finally {
    await app.close();
  }
}

void main();
