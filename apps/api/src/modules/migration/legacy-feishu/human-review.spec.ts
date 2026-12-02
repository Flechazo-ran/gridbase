import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HumanReviewBuilder } from "./human-review";
import { LegacyMapper } from "./legacy-mapper";
import { MigrationReportWriter } from "./migration-report.writer";
import type { LegacyField, LegacyRecord, LegacySnapshot, LegacyTableSnapshot } from "./migration.types";

const cell = (value: unknown) => ({ value });
const text = (value: string) => [{ type: "text", text: value }];
const field = (id: string, name: string, type = 1, property: Record<string, unknown> = {}): LegacyField => ({ id, name, type, property, isPrimary: false });
const table = (id: string, name: string, primaryFieldId: string, fields: LegacyField[], records: LegacyRecord[]): LegacyTableSnapshot => ({
  id,
  name,
  primaryFieldId,
  fields: fields.map((item) => ({ ...item, isPrimary: item.id === primaryFieldId })),
  views: [],
  records,
  recordMeta: {},
  schemaVersion: 5,
  revision: 1,
});

function fixture(): LegacySnapshot {
  const contractFields = [
    field("contractUnit", "单位名称", 21),
    field("contractStandard", "标准", 21),
    field("date", "签订时间", 5),
    field("amount", "合同金额", 2),
    field("paid", "已支付金额", 2),
    field("notes", "备注"),
    field("attachment", "附件", 17),
    field("contact", "合同联系人"),
    field("phone", "电话", 13),
    field("email", "邮箱"),
  ];
  const standardOptions = { options: [{ id: "optA", name: "标准A" }, { id: "optB", name: "标准B" }] };
  const participantFields = [
    field("participantStandard", "标准名称", 3, standardOptions),
    field("participantUnit", "参编单位名称"),
    field("order", "原始顺序", 2),
    field("batch", "导入批次号"),
    field("participantNotes", "备注"),
  ];
  const helperFields = [
    field("task", "导入任务"),
    field("helperBatch", "导入批次号", 1005),
    field("helperStandard", "标准名称", 3, standardOptions),
    field("rawList", "原始参编单位名单"),
  ];
  return {
    fingerprint: {
      absolutePath: "/private/fixture.base",
      size: 1,
      modifiedAt: new Date(0).toISOString(),
      modifiedAtEpochMs: 0,
      sha256: "a".repeat(64),
      format: "FEISHU_BASE_JSON_GZIP_SNAPSHOT",
    },
    base: { name: "Fixture", timezone: "Asia/Shanghai", schemaVersion: 5, signaturePresent: true },
    tables: [
      table("contracts", "客户合同信息表", "unused", contractFields, [
        { id: "contract1", cells: { contractUnit: cell(["unitA"]), contractStandard: cell(["standardA"]), date: cell(Date.UTC(2026, 0, 1)), amount: cell(100), paid: cell(20), notes: cell(null), attachment: cell(null), contact: cell(text("联系人一")), phone: cell({ fullPhoneNum: "10001" }), email: cell(text("one@example.test")) } },
        { id: "contract2", cells: { contractUnit: cell(["unitA"]), contractStandard: cell(["standardB"]), date: cell(Date.UTC(2026, 1, 1)), amount: cell(50), paid: cell(50), notes: cell(null), attachment: cell(null), contact: cell(text("联系人二")), phone: cell({ fullPhoneNum: "10002" }), email: cell(text("two@example.test")) } },
      ]),
      table("customerMirror", "客户管理表", "mirrorPrimary", [field("mirrorPrimary", "主字段"), field("customerSource", "来源记录", 18)], [
        { id: "cm1", cells: { customerSource: cell(["contract1"]) } },
        { id: "cm2", cells: { customerSource: cell(["contract2"]) } },
      ]),
      table("contractMirror", "合同管理表", "mirrorPrimary", [field("mirrorPrimary", "主字段"), field("contractSource", "来源记录", 18)], [
        { id: "km1", cells: { contractSource: cell(["contract1"]) } },
        { id: "km2", cells: { contractSource: cell(["contract2"]) } },
      ]),
      table("standards", "标准库", "standardName", [field("standardName", "标准名称")], [
        { id: "standardA", cells: { standardName: cell(text("标准A")) } },
        { id: "standardB", cells: { standardName: cell(text("标准B")) } },
      ]),
      table("units", "单位基础库", "unitName", [field("unitName", "单位全称")], [
        { id: "unitA", cells: { unitName: cell(text("单位A")) } },
        { id: "unitB", cells: { unitName: cell(text("单位B")) } },
        { id: "unitX", cells: { unitName: cell(text("单位X")) } },
      ]),
      table("participants", "标准参编情况表", "participantUnit", participantFields, [
        { id: "participant1", cells: { participantStandard: cell("optA"), participantUnit: cell(text("单位A")), order: cell(1), batch: cell(text("A")), participantNotes: cell(null) } },
        { id: "participant2", cells: { participantStandard: cell("optA"), participantUnit: cell(text("单位B")), order: cell(1), batch: cell(text("A")), participantNotes: cell(null) } },
        { id: "participant3", cells: { participantStandard: cell("optB"), participantUnit: cell(text("单位X")), order: cell(null), batch: cell(text("B")), participantNotes: cell(null) } },
      ]),
      table("import", "参编名单导入表", "task", helperFields, [
        { id: "helper1", cells: { task: cell(text("helper")), helperBatch: cell([{ number: 1, sequence: 1 }]), helperStandard: cell("optA"), rawList: cell(text("单位A、单位B")) } },
      ]),
    ],
    automations: [],
    forms: [],
    extraInfoKeys: [],
  };
}

describe("Legacy migrationA.1 human review preparation", () => {
  it("builds deterministic proposals without applying them and reconciles withheld relations", () => {
    const snapshot = fixture();
    snapshot.tables.find((item) => item.name === "标准参编情况表")!.recordMeta.participant1 = {
      recMeta: { createdTime: Date.UTC(2026, 0, 1) / 1_000, modifiedTime: Date.UTC(2026, 0, 2) / 1_000 },
    };
    const preview = new LegacyMapper().map(snapshot);
    const review = new HumanReviewBuilder().build(snapshot, preview);
    expect(review.participantOrder.reviewRecordCount).toBe(3);
    expect(review.participantOrder.groups).toEqual(expect.arrayContaining([
      expect.objectContaining({ standardName: "标准A", recordCount: 2, deterministicOrderRecoveryAvailable: true }),
      expect.objectContaining({ standardName: "标准B", recordCount: 1, deterministicOrderRecoveryAvailable: false }),
    ]));
    const standardA = review.participantOrder.groups.find((group) => group.standardName === "标准A")!;
    expect(standardA.rows.map((row) => [row.participantUnit, row.proposedOrder])).toEqual([["单位A", 1], ["单位B", 2]]);
    expect(standardA.rows[0]?.legacyCreatedAt).toBe("2026-01-01T00:00:00.000Z");
    expect(preview.participants.find((row) => row.sourceRecordId === "participant2")?.target.participantOrder).toBe(1);
    expect(review.relationReadiness).toMatchObject({ zeroContract: 2, oneContract: 1, readyRelationEdges: 0, allOneContractRowsWithheld: true, blockingIssues: [] });
  });

  it("uses positive classification evidence and handles structured phone values", () => {
    const snapshot = fixture();
    const preview = new LegacyMapper().map(snapshot);
    const review = new HumanReviewBuilder().build(snapshot, preview);
    expect(review.classification).toMatchObject({ formal: 2, test: 0, unknown: 0 });
    expect(preview.contracts.every((row) => row.classificationEvidence.includes("CONTRACT_MIRROR_REFERENCES_SOURCE_EXACTLY_ONCE"))).toBe(true);
    expect(review.contacts.find((fieldReview) => fieldReview.fieldName === "电话")).toMatchObject({ nonblankCount: 2, distinctCount: 2, distributionAssessment: "CONTRACT_LEVEL_EVIDENCE" });
  });

  it("raises a blocking reconciliation issue when a one-contract row is unexpectedly READY", () => {
    const snapshot = fixture();
    const preview = new LegacyMapper().map(snapshot);
    preview.participants.find((row) => row.sourceRecordId === "participant1")!.status = "READY";
    const review = new HumanReviewBuilder().build(snapshot, preview);
    expect(review.relationReadiness).toMatchObject({ allOneContractRowsWithheld: false, blockingIssues: ["MIGRATION_VERIFICATION_INCONSISTENCY"] });
    expect(review.readiness).toMatchObject({ canCommit: "NO", blockingIssues: ["MIGRATION_VERIFICATION_INCONSISTENCY"] });
  });

  it("writes the ignored human-review package and explicit commit readiness", async () => {
    const reportDirectory = await mkdtemp(join(tmpdir(), "legacy_migrationa1-review-"));
    try {
      const snapshot = fixture();
      const preview = new LegacyMapper().map(snapshot);
      await new MigrationReportWriter(reportDirectory).writePreviewSuite(snapshot, preview);
      const names = [
        "participant-order-human-review.md",
        "participant-order-human-review.json",
        "participant-order-final-review.md",
        "relation-readiness-explanation.md",
        "formal-test-classification-review.md",
        "contact-fields-review.md",
        "human-decision-summary.md",
      ];
      await expect(Promise.all(names.map((name) => readFile(join(reportDirectory, name), "utf8")))).resolves.toHaveLength(names.length);
      await expect(readFile(join(reportDirectory, "migration-preview.md"), "utf8")).resolves.toContain("Can Commit: MANUAL_REVIEW_REQUIRED");
      await expect(readFile(join(reportDirectory, "human-decision-summary.md"), "utf8")).resolves.toContain("Unresolved human decision count: 1");
    } finally {
      await rm(reportDirectory, { recursive: true, force: true });
    }
  });
});
