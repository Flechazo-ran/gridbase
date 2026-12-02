import { gzipSync } from "node:zlib";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LegacyReader } from "./legacy-reader";
import { MigrationReportWriter } from "./migration-report.writer";
import type { LegacySnapshot, MigrationPreview } from "./migration.types";

const packed = (value: unknown): string => gzipSync(Buffer.from(JSON.stringify(value))).toString("base64");

describe("Legacy migration LegacyReader", () => {
  let directory: string;

  beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), "legacy_migration-reader-")); });
  afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

  it("fingerprints and reads the JSON/gzip snapshot without exposing workflow secrets", async () => {
    const source = join(directory, "fixture.base");
    const schema = {
      base: { name: "Fixture", timezone: "Asia/Shanghai", schemaVersion: 5 },
      tableMap: { tbl1: { id: "tbl1", name: "Fixture Table" } },
      data: {
        table: { meta: { id: "tbl1", schemaVersion: 5, rev: 1 }, primaryKey: "fld1", fieldMap: { fld1: { name: "Name", type: 1 } }, viewMap: {} },
        recordMap: { rec1: { fld1: { value: [{ type: "text", text: "value" }] } } },
        recordMeta: {},
      },
    };
    await writeFile(source, JSON.stringify({
      gzipSnapshot: packed([{ schema }]),
      gzipAutomation: packed([{ id: "auto1", trigger_name: "Trigger", status: 1, delete_flag: 0, webhook_token: "must-not-leak", nodeSchema: {} }]),
      gzipFormConfigs: packed([{ tableID: "tbl1", viewID: "view1", shareType: 1, shareConfig: { token: "must-not-leak" } }]),
      gzipExtraInfo: packed({ dashboardVersion: {} }),
      sign: "signature",
    }));
    const snapshot = await new LegacyReader().read(source);
    expect(snapshot.fingerprint.sha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(snapshot.tables[0]).toMatchObject({ name: "Fixture Table", primaryFieldId: "fld1" });
    expect(snapshot.automations[0]).toEqual({ id: "auto1", triggerName: "Trigger", status: 1, deleted: false, nodeSchemaPresent: true });
    expect(JSON.stringify(snapshot)).not.toContain("must-not-leak");
  });

  it("writes private reports without workflow/share secrets", async () => {
    const reports = join(directory, "reports");
    const snapshot = {
      fingerprint: { absolutePath: join(directory, "fixture.base"), size: 1, modifiedAt: new Date(0).toISOString(), modifiedAtEpochMs: 0, sha256: "a".repeat(64), format: "FEISHU_BASE_JSON_GZIP_SNAPSHOT" },
      base: { name: "Fixture", timezone: "Asia/Shanghai", schemaVersion: 5, signaturePresent: true },
      tables: [], automations: [], forms: [], extraInfoKeys: [],
    } satisfies LegacySnapshot;
    const preview = {
      mappingVersion: "legacy_migrationa-v1", sourceFingerprint: snapshot.fingerprint, targetSchemaFingerprint: "b".repeat(64), migrationRunId: "c".repeat(64), resolutionFingerprint: null, decisionVersion: null, resolutionApplied: false, expectedCounts: null, relationExpectation: null, status: "PREVIEW_READY",
      tableAssessments: [], contracts: [], participants: [], issues: [],
      counts: { sourceTables: 0, sourceRecords: 0, contractsReady: 0, contractsReview: 0, contractsExcluded: 0, participantsReady: 0, participantsReview: 0, participantsExcluded: 0, participantsWithNoContract: 0, participantsWithOneContract: 0, participantsWithMultipleContracts: 0, manualReviewItems: 0 },
    } satisfies MigrationPreview;
    await new MigrationReportWriter(reports).writePreviewSuite(snapshot, preview);
    expect(await readFile(join(reports, "migration-preview.json"), "utf8")).toContain("PREVIEW_READY");
  });
});
