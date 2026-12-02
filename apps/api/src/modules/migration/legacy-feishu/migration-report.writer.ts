import { chmod, mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { LEGACY_MIGRATION_MAPPING_VERSION, TARGET_SCHEMA_FINGERPRINT } from "./migration.constants";
import { auditLegacyFields } from "./legacy-field-audit";
import { MigrationResolutionService } from "./migration-resolution";
import {
  classificationReviewMarkdown,
  contactFieldsReviewMarkdown,
  HumanReviewBuilder,
  humanDecisionSummaryMarkdown,
  participantOrderFinalReviewMarkdown,
  participantOrderReviewMarkdown,
  relationReadinessMarkdown,
} from "./human-review";
import type { DryRunVerification, FormalMigrationVerification, LegacyFieldAudit, LegacySnapshot, MigrationPreview } from "./migration.types";

export class MigrationReportWriter {
  constructor(private readonly reportDirectory: string) {}

  async writePreviewSuite(snapshot: LegacySnapshot, preview: MigrationPreview): Promise<void> {
    await this.ensureDirectory();
    const fieldMappings = auditLegacyFields(snapshot);
    const humanReview = new HumanReviewBuilder().build(snapshot, preview);
    const resolutionCatalog = new MigrationResolutionService().catalog(snapshot, preview);
    const structure = {
      sourceFingerprint: snapshot.fingerprint,
      base: snapshot.base,
      counts: {
        tables: snapshot.tables.length,
        records: snapshot.tables.reduce((sum, table) => sum + table.records.length, 0),
        fields: snapshot.tables.reduce((sum, table) => sum + table.fields.length, 0),
        views: snapshot.tables.reduce((sum, table) => sum + table.views.length, 0),
        automations: snapshot.automations.length,
        forms: snapshot.forms.length,
      },
      tables: snapshot.tables.map((table) => ({
        id: table.id,
        name: table.name,
        schemaVersion: table.schemaVersion,
        revision: table.revision,
        primaryFieldId: table.primaryFieldId,
        recordCount: table.records.length,
        fields: table.fields.map((field) => ({ id: field.id, name: field.name, legacyType: field.type, isPrimary: field.isPrimary, property: this.safeFieldProperty(field.property) })),
        views: table.views.map((view) => ({
          id: view.id,
          name: view.name,
          legacyType: view.type,
          fieldIds: this.stringArray(view.property.fields),
          sortInfo: this.objectArray(view.property.sortInfo),
          groupInfo: this.objectArray(view.property.group),
          hasFilter: view.property.filterInfo !== null && view.property.filterInfo !== undefined,
          recordOrderCount: this.stringArray(view.property.records).length,
        })),
      })),
      automations: snapshot.automations,
      forms: snapshot.forms,
      extraInfoKeys: snapshot.extraInfoKeys,
      secretsIncluded: false,
    };
    const mapping = {
      mappingVersion: LEGACY_MIGRATION_MAPPING_VERSION,
      sourceFingerprint: snapshot.fingerprint,
      targetSchemaFingerprint: TARGET_SCHEMA_FINGERPRINT,
      migrationRunId: preview.migrationRunId,
      tableAssessments: preview.tableAssessments,
      targetTables: [
        {
          name: "客户合同信息表",
          source: "客户合同信息表",
          semantics: "one source row becomes one signed contract row; duplicate-like rows are never merged",
          fields: [
            { target: "客户单位", source: "单位名称 -> 单位基础库.单位全称", transform: "NFKC + trim + whitespace normalization" },
            { target: "标准名称", source: "标准 -> 标准库.标准名称", transform: "NFKC + trim + whitespace normalization" },
            { target: "签约日期", source: "签订时间", transform: `date-only in ${snapshot.base.timezone}` },
            { target: "合同联系人", source: "合同联系人", transform: "contract-level text; NFKC + trim" },
            { target: "电话", source: "电话", transform: "contract-level text; no phone-number parser" },
            { target: "邮箱", source: "邮箱", transform: "contract-level text; blank remains blank" },
            { target: "合同金额", source: "合同金额", transform: "finite number or blank" },
            { target: "累计到账金额", source: "已支付金额", transform: "finite number or blank" },
            { target: "备注", source: "备注", transform: "rich-text fragments to plain long_text" },
          ],
          notImported: ["合同记录", "未支付金额", "参编名单匹配数量", "参编名单状态", "同步状态", "负责人", "附件 bytes"],
        },
        {
          name: "标准参编情况表",
          source: "标准参编情况表",
          semantics: "one source row becomes one standard participant row after exact duplicate and order validation",
          fields: [
            { target: "标准名称", source: "标准名称 Option label", transform: "exact Option ID lookup, then normalization" },
            { target: "参编单位", source: "参编单位名称", transform: "NFKC + trim + whitespace normalization" },
            { target: "参编顺序", source: "原始顺序", transform: "positive integer; no automatic cross-batch reordering" },
            { target: "关联合同", source: "not copied", transform: "recomputed exact normalized unit + standard match against active imported contracts" },
            { target: "备注", source: "备注", transform: "rich-text fragments to plain long_text" },
          ],
          notImported: ["导入批次号", "参编方式", "签约排序值", "合同数量", "合同金额明细", "合同金额合计"],
        },
      ],
      targetPhysicalBusinessTables: 2,
      targetMirrorTables: 0,
      targetStandardLibraryTable: 0,
      legacyRelationIdsCopied: false,
      fuzzyMatching: false,
      fieldMappings,
      relationExpectationRevision: preview.relationExpectation,
    };
    const normalization = {
      mappingVersion: LEGACY_MIGRATION_MAPPING_VERSION,
      sourceFingerprint: snapshot.fingerprint,
      identityRules: ["NFKC", "TRIM", "COLLAPSE_HORIZONTAL_WHITESPACE", "NORMALIZE_LINE_BREAKS", "LATIN_CASE_INSENSITIVE_MATCH_ONLY"],
      noFuzzyRewrite: true,
      contracts: preview.contracts.map((row) => ({ sourceRecordId: row.sourceRecordId, customerUnit: { raw: row.raw.customerUnit, normalized: row.target.customerUnit }, standardName: { raw: row.raw.standardName, normalized: row.target.standardName }, rules: row.normalizationRules })),
      participants: preview.participants.map((row) => ({ sourceRecordId: row.sourceRecordId, standardName: { raw: row.raw.standardName, normalized: row.target.standardName }, participantUnit: { raw: row.raw.participantUnit, normalized: row.target.participantUnit }, rules: row.normalizationRules })),
      unitNormalizationCollisions: this.normalizationCollisions([
        ...preview.contracts.map((row) => ({ raw: row.raw.customerUnit, normalized: row.target.customerUnit })),
        ...preview.participants.map((row) => ({ raw: row.raw.participantUnit, normalized: row.target.participantUnit })),
      ]),
      standardNormalizationCollisions: this.normalizationCollisions([
        ...preview.contracts.map((row) => ({ raw: row.raw.standardName, normalized: row.target.standardName })),
        ...preview.participants.map((row) => ({ raw: row.raw.standardName, normalized: row.target.standardName })),
      ]),
      normalizationDerivedExactMatches: this.normalizationDerivedExactMatches(preview),
    };
    const conflicts = {
      mappingVersion: LEGACY_MIGRATION_MAPPING_VERSION,
      sourceFingerprint: snapshot.fingerprint,
      migrationRunId: preview.migrationRunId,
      status: preview.status,
      manualReviewRequired: preview.counts.manualReviewItems > 0,
      relationExpectationRevision: preview.relationExpectation,
      issues: preview.issues,
    };
    const resolutionTemplate = {
      sourceFingerprint: snapshot.fingerprint.sha256,
      mappingVersion: LEGACY_MIGRATION_MAPPING_VERSION,
      targetSchemaFingerprint: TARGET_SCHEMA_FINGERPRINT,
      resolutionFingerprint: preview.resolutionFingerprint,
      migrationRunId: preview.migrationRunId,
      instructions: "Keep the completed resolution in private/migration. Every catalog item requires one explicit bound decision; approve-all is invalid.",
      decisionVersion: preview.decisionVersion,
      reviewItems: resolutionCatalog,
    };
    await Promise.all([
      this.json("legacy-source-fingerprint.json", { fingerprint: snapshot.fingerprint, verifiedBeforeAndAfterRead: true }),
      this.json("legacy-structure-report.json", structure),
      this.markdown("legacy-structure-report.md", this.structureMarkdown(structure)),
      this.json("migration-mapping.json", mapping),
      this.markdown("migration-mapping.md", this.mappingMarkdown(preview, fieldMappings)),
      this.json("migration-normalization-report.json", normalization),
      this.markdown("migration-normalization-report.md", this.normalizationMarkdown(preview)),
      this.json("migration-conflicts.json", conflicts),
      this.markdown("migration-conflicts.md", this.conflictsMarkdown(preview)),
      this.json("migration-preview.json", preview),
      this.markdown("migration-preview.md", this.previewMarkdown(preview, humanReview.readiness)),
      this.json("migration-resolution-template.json", resolutionTemplate),
      this.json("migration-relation-expectation-revision.json", {
        sourceFingerprint: snapshot.fingerprint.sha256,
        mappingVersion: preview.mappingVersion,
        targetSchemaFingerprint: preview.targetSchemaFingerprint,
        resolutionFingerprint: preview.resolutionFingerprint,
        migrationRunId: preview.migrationRunId,
        relationExpectation: preview.relationExpectation,
        normalizationDerivedExactMatches: this.normalizationDerivedExactMatches(preview),
      }),
      this.markdown("migration-relation-expectation-revision.md", this.relationExpectationMarkdown(preview)),
      this.json("participant-order-human-review.json", {
        sourceFingerprint: humanReview.sourceFingerprint,
        reviewRecordCount: humanReview.participantOrder.reviewRecordCount,
        groups: humanReview.participantOrder.groups,
      }),
      this.markdown("participant-order-human-review.md", participantOrderReviewMarkdown(humanReview)),
      this.markdown("participant-order-final-review.md", participantOrderFinalReviewMarkdown(humanReview)),
      this.markdown("relation-readiness-explanation.md", relationReadinessMarkdown(humanReview)),
      this.markdown("formal-test-classification-review.md", classificationReviewMarkdown(humanReview)),
      this.markdown("contact-fields-review.md", contactFieldsReviewMarkdown(humanReview)),
      this.markdown("human-decision-summary.md", humanDecisionSummaryMarkdown(humanReview)),
    ]);
  }

  async writeDryRunVerification(verification: DryRunVerification): Promise<void> {
    await this.ensureDirectory();
    await Promise.all([
      this.json("migration-dryrun-verification.json", verification),
      this.markdown("migration-dryrun-verification.md", [
        "# Legacy migrationA Migration Dry-run Verification",
        "",
        `- Status: ${verification.status}`,
        `- Migration run ID: \`${verification.migrationRunId}\``,
        `- Mapping version: \`${verification.mappingVersion}\``,
        `- Resolution fingerprint: \`${verification.resolutionFingerprint}\``,
        `- Database: \`${verification.databaseName}\``,
        `- Contracts created: ${verification.contractsCreated}`,
        `- Participants created: ${verification.participantsCreated}`,
        `- Relation edges: ${verification.relationEdgesCreated}`,
        `- Contract contact/phone/email nonblank: ${verification.contractContactNonblank}/${verification.phoneNonblank}/${verification.emailNonblank}`,
        `- Participation 0/1/2+ contracts: ${verification.participantsWithNoContract}/${verification.participantsWithOneContract}/${verification.participantsWithMultipleContracts}`,
        `- Participant order complete: ${verification.participantOrderComplete}`,
        `- Participant relation rows verified: ${verification.relationRowsVerified}`,
        `- Signed/unsigned View rows: ${verification.signedViewRows}/${verification.unsignedViewRows}`,
        `- Audit rows: ${verification.auditRowsCreated}`,
        `- Formula values persisted: ${verification.formulaValuesPersisted}`,
        `- Relation values persisted: ${verification.relationValuesPersisted}`,
        `- Rollup values persisted: ${verification.rollupValuesPersisted}`,
        `- Differences: ${verification.differences.length === 0 ? "NONE" : verification.differences.join("; ")}`,
      ].join("\n")),
    ]);
  }

  async writeFormalVerification(verification: FormalMigrationVerification): Promise<void> {
    await this.ensureDirectory();
    await Promise.all([
      this.json("formal-migration-verification.json", verification),
      this.markdown("formal-migration-verification.md", [
        "# Legacy migration Formal Migration Verification",
        "",
        `- Status: ${verification.status}`,
        `- Migration Run ID: \`${verification.migrationRunId}\``,
        `- Source fingerprint: \`${verification.sourceFingerprint}\``,
        `- Committed at: ${verification.committedAt}`,
        `- Backup: \`${verification.backup.path}\``,
        `- Backup size/SHA256: ${verification.backup.size} / \`${verification.backup.sha256}\``,
        `- Backup pg_restore list/test restore: ${verification.backup.restoreListStatus}/${verification.backup.testRestoreStatus}`,
        `- Contracts: ${verification.contractsCreated}/30`,
        `- Participation: ${verification.participantsCreated}/28`,
        `- Relations: ${verification.relationEdgesCreated}/11`,
        `- Contract/participant source traces: ${verification.contractSourceTraces}/30, ${verification.participantSourceTraces}/28`,
        `- Contact/phone/email nonblank: ${verification.contractContactNonblank}/${verification.phoneNonblank}/${verification.emailNonblank}`,
        `- Formula/Rollup persisted values: ${verification.formulaValuesPersisted}/${verification.rollupValuesPersisted}`,
        `- Relation values persisted in records.data: ${verification.relationValuesPersisted}`,
        `- Participation 0/1/2+: ${verification.participantsWithNoContract}/${verification.participantsWithOneContract}/${verification.participantsWithMultipleContracts}`,
        `- Views signed/unsigned: ${verification.signedViewRows}/${verification.unsignedViewRows}`,
        `- Migration summary audits: ${verification.migrationSummaryAudits}`,
        `- Result fingerprint: \`${verification.actualResultFingerprint}\``,
        `- Approved preview fingerprint match: ${verification.resultFingerprintMatches ? "PASS" : "FAIL"}`,
        `- Duplicate retry: ${verification.duplicateRetryRejected ? "REJECTED" : "NOT_YET_VERIFIED"}`,
        `- Differences: ${verification.differences.length === 0 ? "NONE" : verification.differences.join("; ")}`,
      ].join("\n")),
    ]);
  }

  async writeFormalReceipt(
    verification: FormalMigrationVerification,
    receiptPath: string,
    migrationCodeGitCommit: string,
    endingGitCommit: string | null,
  ): Promise<void> {
    const path = resolve(receiptPath);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, `${JSON.stringify({
      migrationRunId: verification.migrationRunId,
      sourceFingerprint: verification.sourceFingerprint,
      mappingVersion: verification.mappingVersion,
      targetSchemaFingerprint: verification.targetSchemaFingerprint,
      resolutionFingerprint: verification.resolutionFingerprint,
      targetDatabaseName: verification.databaseName,
      committedAt: verification.committedAt,
      contracts: verification.contractsCreated,
      participation: verification.participantsCreated,
      relations: verification.relationEdgesCreated,
      verificationStatus: verification.status,
      resultFingerprint: verification.actualResultFingerprint,
      duplicateRetryRejected: verification.duplicateRetryRejected,
      backup: verification.backup,
      migrationCodeGitCommit,
      endingGitCommit,
    }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    await chmod(path, 0o600);
  }

  private async ensureDirectory(): Promise<void> { await mkdir(resolve(this.reportDirectory), { recursive: true, mode: 0o700 }); }
  private async json(name: string, value: unknown): Promise<void> { const path = resolve(this.reportDirectory, name); await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 }); await chmod(path, 0o600); }
  private async markdown(name: string, value: string): Promise<void> { const path = resolve(this.reportDirectory, name); await writeFile(path, `${value.trim()}\n`, { encoding: "utf8", mode: 0o600 }); await chmod(path, 0o600); }

  private safeFieldProperty(property: Record<string, unknown>): Record<string, unknown> {
    const allowed = ["formatter", "currencyCode", "multiple", "tableId", "backFieldId", "backFieldName", "formula", "rollup", "targetField", "dateFormat", "displayTimeZone", "optionsType"];
    const result = Object.fromEntries(allowed.filter((key) => property[key] !== undefined).map((key) => [key, property[key]]));
    if (Array.isArray(property.options)) result.options = property.options.flatMap((raw) => {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return [];
      const option = raw as Record<string, unknown>;
      return typeof option.id === "string" && typeof option.name === "string" ? [{ id: option.id, name: option.name }] : [];
    });
    return result;
  }

  private stringArray(value: unknown): string[] { return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []; }
  private objectArray(value: unknown): Record<string, unknown>[] { return Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null && !Array.isArray(item)) : []; }
  private esc(value: unknown): string { return String(value ?? "").replaceAll("|", "\\|").replace(/[\r\n]+/g, " "); }
  private normalizationCollisions(values: Array<{ raw: string; normalized: string }>): Array<{ normalized: string; rawValues: string[] }> {
    const groups = new Map<string, { normalized: string; rawValues: Set<string> }>();
    for (const value of values) {
      const key = value.normalized.toLocaleLowerCase("en-US");
      const group = groups.get(key) ?? { normalized: value.normalized, rawValues: new Set<string>() };
      group.rawValues.add(value.raw);
      groups.set(key, group);
    }
    return [...groups.values()]
      .filter((group) => group.rawValues.size > 1)
      .map((group) => ({ normalized: group.normalized, rawValues: [...group.rawValues].sort() }))
      .sort((left, right) => left.normalized.localeCompare(right.normalized));
  }

  private normalizationDerivedExactMatches(preview: MigrationPreview) {
    const approvedIds = new Set(preview.relationExpectation?.normalizationDerivedParticipantSourceRecordIds ?? []);
    return preview.participants.filter((row) => approvedIds.has(row.sourceRecordId)).map((row) => ({
      sourceRecordId: row.sourceRecordId,
      standardName: row.target.standardName,
      participantUnitRaw: row.raw.participantUnit,
      participantUnitNormalized: row.target.participantUnit,
      normalizationRules: row.normalizationRules,
      matchedContractSourceRecordIds: row.matchedContractSourceRecordIds,
      exactMatch: row.matchedContractSourceRecordIds.length > 0,
    }));
  }

  private relationExpectationMarkdown(preview: MigrationPreview): string {
    const revision = preview.relationExpectation;
    if (!revision) return "# Relation Expectation Revision\n\nStatus: NOT_APPLIED";
    const lines = [
      "# Relation Expectation Revision",
      "",
      `Status: ${revision.status}`,
      `Reason: ${revision.reason}`,
      `Old provisional 0/1/2+/edges: ${revision.provisional.participantsWithNoContract}/${revision.provisional.participantsWithOneContract}/${revision.provisional.participantsWithMultipleContracts}/${revision.provisional.activeRelationEdges}`,
      `Verified normalized 0/1/2+/edges: ${revision.approved.participantsWithNoContract}/${revision.approved.participantsWithOneContract}/${revision.approved.participantsWithMultipleContracts}/${revision.approved.activeRelationEdges}`,
      `Normalization-derived new exact matches: ${revision.normalizationDerivedNewExactMatches}`,
      "",
      "| Source Record | Raw participant | Normalized participant | Rules | Exact target contracts |",
      "| --- | --- | --- | --- | ---: |",
    ];
    for (const row of this.normalizationDerivedExactMatches(preview)) lines.push(`| ${row.sourceRecordId} | ${this.esc(row.participantUnitRaw)} | ${this.esc(row.participantUnitNormalized)} | ${row.normalizationRules.join(", ")} | ${row.matchedContractSourceRecordIds.length} |`);
    return lines.join("\n");
  }

  private structureMarkdown(structure: { counts: Record<string, number>; tables: Array<{ id: string; name: string; recordCount: number; fields: Array<{ name: string; legacyType: number; isPrimary: boolean }>; views: Array<{ name: string }> }>; base: { timezone: string }; automations: unknown[]; forms: unknown[] }): string {
    const lines = ["# Legacy Structure Report", "", `Timezone: \`${structure.base.timezone}\``, "", "| Table | Classification pending mapping | Records | Fields | Views |", "| --- | --- | ---: | ---: | ---: |"];
    for (const table of structure.tables) lines.push(`| ${this.esc(table.name)} | See migration mapping | ${table.recordCount} | ${table.fields.length} | ${table.views.length} |`);
    lines.push("", `Automations: ${structure.automations.length}; form configurations: ${structure.forms.length}. Secrets and share configuration are intentionally excluded.`);
    return lines.join("\n");
  }

  private mappingMarkdown(preview: MigrationPreview, fieldMappings: LegacyFieldAudit[]): string {
    const lines = ["# Migration Mapping", "", `Mapping version: \`${preview.mappingVersion}\``, "", "| Legacy Table | Classification | Target handling |", "| --- | --- | --- |"];
    for (const table of preview.tableAssessments) lines.push(`| ${this.esc(table.name)} | ${table.classification} | ${this.esc(table.reason)} |`);
    lines.push(
      "",
      "Only `客户合同信息表` and `标准参编情况表` create Target Records. Mirror tables, `标准库`, reference libraries and import helpers do not create Target physical Tables.",
      "",
      "## Field Mapping",
      "",
      "| Legacy Table | Legacy Field | Disposition | Target | Nonblank | Reason |",
      "| --- | --- | --- | --- | ---: | --- |",
    );
    for (const field of fieldMappings) {
      const target = field.targetTable && field.targetField ? `${field.targetTable}.${field.targetField}` : "-";
      lines.push(`| ${this.esc(field.sourceTableName)} | ${this.esc(field.sourceFieldName)} | ${field.disposition} | ${this.esc(target)} | ${field.nonblankCount} | ${this.esc(field.reason)} |`);
    }
    return lines.join("\n");
  }

  private normalizationMarkdown(preview: MigrationPreview): string {
    const changedContracts = preview.contracts.filter((row) => row.raw.customerUnit !== row.target.customerUnit || row.raw.standardName !== row.target.standardName).length;
    const changedParticipants = preview.participants.filter((row) => row.raw.participantUnit !== row.target.participantUnit || row.raw.standardName !== row.target.standardName).length;
    return ["# Migration Normalization Report", "", "Rules: NFKC, trim, whitespace normalization and Latin case-insensitive matching keys. Raw values remain in the ignored JSON report.", "", `Contracts with normalized identity changes: ${changedContracts}`, `Participants with normalized identity changes: ${changedParticipants}`, "", "Fuzzy rewrite: NONE"].join("\n");
  }

  private conflictsMarkdown(preview: MigrationPreview): string {
    const lines = ["# Migration Conflicts", "", `Status: ${preview.status}`, `Manual review items: ${preview.counts.manualReviewItems}`, "", "| Severity | Code | Entity | Source Record | Message |", "| --- | --- | --- | --- | --- |"];
    for (const issue of preview.issues) lines.push(`| ${issue.severity} | ${issue.code} | ${issue.entityType} | ${issue.sourceRecordId ?? "-"} | ${this.esc(issue.message)} |`);
    return lines.join("\n");
  }

  private previewMarkdown(
    preview: MigrationPreview,
    readiness: {
      blockingIssues: string[];
      manualReviewItems: number;
      humanDecisionTopics: number;
      confirmedDecisionTopics: number;
      unresolvedHumanDecisionTopics: number;
      canCommit: "YES" | "MANUAL_REVIEW_REQUIRED" | "NO";
      formalMigrationCommit: "NOT_STARTED";
    },
  ): string {
    const lines = [
      "# Migration Preview",
      "",
      `Status: ${preview.status}`,
      `Migration run ID: \`${preview.migrationRunId}\``,
      `Resolution fingerprint: \`${preview.resolutionFingerprint ?? "NOT_APPLIED"}\``,
      `Contracts READY/REVIEW/EXCLUDED: ${preview.counts.contractsReady}/${preview.counts.contractsReview}/${preview.counts.contractsExcluded}`,
      `Participants READY/REVIEW/EXCLUDED: ${preview.counts.participantsReady}/${preview.counts.participantsReview}/${preview.counts.participantsExcluded}`,
      "",
      "## Contracts",
      "",
      "| Source Record | Class | Status | Customer | Standard | Date | Amount | Paid |",
      "| --- | --- | --- | --- | --- | --- | ---: | ---: |",
    ];
    for (const row of preview.contracts) lines.push(`| ${row.sourceRecordId} | ${row.classification} | ${row.status} | ${this.esc(row.target.customerUnit)} | ${this.esc(row.target.standardName)} | ${row.target.signedDate ?? ""} | ${row.target.contractAmount ?? ""} | ${row.target.paidAmount ?? ""} |`);
    lines.push("", "## Participants", "", "| Source Record | Class | Status | Standard | Participant | Order | Matches |", "| --- | --- | --- | --- | --- | ---: | ---: |");
    for (const row of preview.participants) lines.push(`| ${row.sourceRecordId} | ${row.classification} | ${row.status} | ${this.esc(row.target.standardName)} | ${this.esc(row.target.participantUnit)} | ${row.target.participantOrder ?? ""} | ${row.matchedContractSourceRecordIds.length} |`);
    lines.push(
      "",
      "## Commit Readiness",
      "",
      `Blocking issues: ${readiness.blockingIssues.length}${readiness.blockingIssues.length > 0 ? ` (${readiness.blockingIssues.join(", ")})` : ""}`,
      `Raw review items: ${readiness.manualReviewItems}; confirmed decisions: ${readiness.confirmedDecisionTopics}; unresolved human decisions: ${readiness.unresolvedHumanDecisionTopics}`,
      `Can Commit: ${readiness.canCommit}`,
      `Formal Migration Commit: ${readiness.formalMigrationCommit}`,
      ...(preview.relationExpectation ? [
        `Relation expectation: ${preview.relationExpectation.status}`,
        `Approved 0/1/2+/edges: ${preview.relationExpectation.approved.participantsWithNoContract}/${preview.relationExpectation.approved.participantsWithOneContract}/${preview.relationExpectation.approved.participantsWithMultipleContracts}/${preview.relationExpectation.approved.activeRelationEdges}`,
      ] : []),
      "",
      "Raw Preview evidence remains in migration-preview.json. Proposed human-review decisions have not been applied.",
    );
    return lines.join("\n");
  }
}
