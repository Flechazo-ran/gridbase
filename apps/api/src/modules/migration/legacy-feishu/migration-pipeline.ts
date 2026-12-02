import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { DEFAULT_LEGACY_SOURCE, DEFAULT_LEGACY_MIGRATION_REPORT_DIR, DEFAULT_LEGACY_MIGRATION_RESOLUTION } from "./migration.constants";
import { LegacyMapper } from "./legacy-mapper";
import { LegacyReader } from "./legacy-reader";
import { MigrationReportWriter } from "./migration-report.writer";
import { MigrationResolutionService } from "./migration-resolution";
import type { LegacySnapshot, MigrationPreview } from "./migration.types";

export class LegacyMigrationPipeline {
  constructor(
    private readonly reader = new LegacyReader(),
    private readonly mapper = new LegacyMapper(),
    private readonly resolution = new MigrationResolutionService(),
  ) {}

  async preview(options: { sourcePath?: string; reportDirectory?: string; resolutionPath?: string | null; writeReports?: boolean } = {}): Promise<{ snapshot: LegacySnapshot; preview: MigrationPreview; reports: MigrationReportWriter }> {
    const workspaceRoot = this.workspaceRoot(process.env.INIT_CWD ?? process.cwd());
    const sourcePath = resolve(workspaceRoot, options.sourcePath ?? process.env.LEGACY_FEISHU_BASE_PATH ?? DEFAULT_LEGACY_SOURCE);
    const reportDirectory = resolve(workspaceRoot, options.reportDirectory ?? process.env.LEGACY_MIGRATION_REPORT_DIR ?? DEFAULT_LEGACY_MIGRATION_REPORT_DIR);
    const configuredResolution = options.resolutionPath === null
      ? null
      : resolve(workspaceRoot, options.resolutionPath ?? process.env.LEGACY_MIGRATION_RESOLUTION_PATH ?? DEFAULT_LEGACY_MIGRATION_RESOLUTION);
    const snapshot = await this.reader.read(sourcePath);
    const mappedPreview = this.mapper.map(snapshot);
    const preview = configuredResolution && existsSync(configuredResolution)
      ? this.resolution.apply(snapshot, mappedPreview, await this.resolution.read(configuredResolution))
      : mappedPreview;
    const reports = new MigrationReportWriter(reportDirectory);
    if (options.writeReports !== false) await reports.writePreviewSuite(snapshot, preview);
    return { snapshot, preview, reports };
  }

  private workspaceRoot(start: string): string {
    let current = resolve(start);
    while (true) {
      if (existsSync(resolve(current, "pnpm-workspace.yaml"))) return current;
      const parent = dirname(current);
      if (parent === current) throw new Error("WORKSPACE_ROOT_NOT_FOUND");
      current = parent;
    }
  }
}
