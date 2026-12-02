import "../config/load-environment";

import { NestFactory } from "@nestjs/core";

import { AppModule } from "../app.module";
import { PrismaService } from "../database/prisma.service";
import { AuditWriter } from "../modules/audit/audit-writer.service";
import { CustomerContractStandardConfigService } from "../modules/business/customer-contract-standard/business-config.service";
import { MigrationDryRunWriter } from "../modules/migration/legacy-feishu/migration-dry-run.writer";
import { MigrationFormalWriter } from "../modules/migration/legacy-feishu/migration-formal.writer";
import { LegacyMigrationPipeline } from "../modules/migration/legacy-feishu/migration-pipeline";
import type { FormalMigrationBackupEvidence } from "../modules/migration/legacy-feishu/migration.types";
import { RecordsService } from "../modules/records/records.service";
import { RecordQueryService } from "../modules/views/record-query.service";
import { ViewsService } from "../modules/views/views.service";

type Command = "audit" | "preview" | "dry-run" | "verify" | "commit" | "verify-formal";

async function main(): Promise<void> {
  const command = process.argv[2] as Command | undefined;
  if (!command || !["audit", "preview", "dry-run", "verify", "commit", "verify-formal"].includes(command)) {
    throw new Error("Usage: legacy-feishu.cli.ts <audit|preview|dry-run|verify|commit|verify-formal>");
  }
  const pipeline = new LegacyMigrationPipeline();
  const result = await pipeline.preview({ writeReports: true });
  if (command === "audit" || command === "preview") {
    process.stdout.write(`${JSON.stringify({
      command,
      status: command === "audit" ? "PASS" : result.preview.status,
      migrationRunId: result.preview.migrationRunId,
      mappingVersion: result.preview.mappingVersion,
      targetSchemaFingerprint: result.preview.targetSchemaFingerprint,
      resolutionFingerprint: result.preview.resolutionFingerprint,
      resolutionApplied: result.preview.resolutionApplied,
      sourceSha256: result.snapshot.fingerprint.sha256,
      tables: result.snapshot.tables.length,
      records: result.preview.counts.sourceRecords,
      manualReviewItems: result.preview.counts.manualReviewItems,
      reports: process.env.LEGACY_MIGRATION_REPORT_DIR ?? "reports/legacy-migration",
    }, null, 2)}\n`);
    return;
  }
  const app = await NestFactory.createApplicationContext(AppModule, { logger: false });
  try {
    if (command === "dry-run" || command === "verify") {
      const writer = new MigrationDryRunWriter(
        app.get(PrismaService),
        app.get(CustomerContractStandardConfigService),
        app.get(RecordsService),
      );
      const verification = command === "dry-run"
        ? await writer.writeAndVerify(result.preview)
        : await writer.verify(result.preview);
      await result.reports.writeDryRunVerification(verification);
      process.stdout.write(`${JSON.stringify(verification, null, 2)}\n`);
      if (verification.status !== "PASS") process.exitCode = 1;
      return;
    }
    const writer = new MigrationFormalWriter(
      app.get(PrismaService),
      app.get(CustomerContractStandardConfigService),
      app.get(RecordsService),
      app.get(AuditWriter),
      app.get(ViewsService),
      app.get(RecordQueryService),
    );
    const backup = formalBackupEvidence();
    const verification = command === "commit"
      ? await writer.commit(result.preview, {
        mode: process.env.MIGRATION_MODE,
        confirmation: process.env.MIGRATION_COMMIT_CONFIRMATION,
        expectedDatabaseName: process.env.MIGRATION_FORMAL_DATABASE_NAME,
        backup,
        migrationCodeGitCommit: requireEnvironment("MIGRATION_CODE_GIT_COMMIT"),
      })
      : await writer.verify(
        result.preview,
        backup,
        process.env.MIGRATION_DUPLICATE_RETRY_CONFIRMED === "true",
        process.env.MIGRATION_FORMAL_DATABASE_NAME,
      );
    await result.reports.writeFormalVerification(verification);
    await result.reports.writeFormalReceipt(
      verification,
      process.env.MIGRATION_RECEIPT_PATH ?? "private/migration/legacy-migration-commit-receipt.json",
      requireEnvironment("MIGRATION_CODE_GIT_COMMIT"),
      process.env.MIGRATION_ENDING_GIT_COMMIT ?? null,
    );
    process.stdout.write(`${JSON.stringify(verification, null, 2)}\n`);
    if (verification.status !== "PASS") process.exitCode = 1;
  } finally {
    await app.close();
  }
}

function formalBackupEvidence(): FormalMigrationBackupEvidence {
  const size = Number(requireEnvironment("MIGRATION_BACKUP_SIZE"));
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error("MIGRATION_BACKUP_SIZE_INVALID");
  const restore = requireEnvironment("MIGRATION_BACKUP_TEST_RESTORE_STATUS");
  if (restore !== "PASS" && restore !== "NOT_RUN") throw new Error("MIGRATION_BACKUP_TEST_RESTORE_STATUS_INVALID");
  return {
    path: requireEnvironment("MIGRATION_BACKUP_PATH"),
    size,
    sha256: requireEnvironment("MIGRATION_BACKUP_SHA256"),
    restoreListStatus: requireEnvironment("MIGRATION_BACKUP_LIST_STATUS") === "PASS" ? "PASS" : (() => { throw new Error("MIGRATION_BACKUP_LIST_STATUS_INVALID"); })(),
    testRestoreStatus: restore,
  };
}

function requireEnvironment(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name}_REQUIRED`);
  return value;
}

void main();
