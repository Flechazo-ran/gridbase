import "../config/load-environment";

import { NestFactory } from "@nestjs/core";

import { AppModule } from "../app.module";
import { BusinessBootstrapService } from "./business-bootstrap.service";

async function main(): Promise<void> {
  const command = process.argv[2] ?? "run";
  if (command !== "run" && command !== "verify") throw new Error("Usage: business-bootstrap <run|verify>");
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ["error", "warn", "log"] });
  try {
    const service = app.get(BusinessBootstrapService);
    const result = command === "run" ? await service.run() : await service.verify();
    console.log(JSON.stringify(result, null, 2));
    if (result.status !== "PASS") process.exitCode = 1;
  } catch (error: unknown) {
    console.error(`Business bootstrap failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  } finally {
    await app.close();
  }
}

void main();
