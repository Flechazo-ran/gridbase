import { LegacyMapper } from "./legacy-mapper";
import { LEGACY_MIGRATION_MAPPING_VERSION, TARGET_SCHEMA_FINGERPRINT, migrationRunId } from "./migration.constants";
import { MigrationResolutionService, migrationResolutionFingerprint } from "./migration-resolution";
import type { LegacyField, LegacyRecord, LegacySnapshot, LegacyTableSnapshot, MigrationResolutionDecision, MigrationResolutionFile } from "./migration.types";

const cell = (value: unknown) => ({ value });
const text = (value: string) => [{ type: "text", text: value }];
const field = (id: string, name: string, type = 1, property: Record<string, unknown> = {}): LegacyField => ({ id, name, type, property, isPrimary: false });
const table = (id: string, name: string, primaryFieldId: string, fields: LegacyField[], records: LegacyRecord[]): LegacyTableSnapshot => ({
  id, name, primaryFieldId, fields: fields.map((item) => ({ ...item, isPrimary: item.id === primaryFieldId })), views: [], records, recordMeta: {}, schemaVersion: 5, revision: 1,
});

function fixture(): LegacySnapshot {
  const participantNames = Array.from({ length: 14 }, (_, index) => `参编单位${index + 1}`);
  const optionProperty = { options: [{ id: "opt", name: "标准S" }] };
  const participantFields = [field("participantStandard", "标准名称", 3, optionProperty), field("participantUnit", "参编单位名称"), field("order", "原始顺序", 2), field("batch", "导入批次号"), field("participantNotes", "备注")];
  const helperFields = [field("task", "导入任务"), field("helperBatch", "导入批次号", 1005), field("helperStandard", "标准名称", 3, optionProperty), field("rawList", "原始参编单位名单")];
  return {
    fingerprint: { absolutePath: "/private/sanitized.base", size: 1, modifiedAt: new Date(0).toISOString(), modifiedAtEpochMs: 0, sha256: "a".repeat(64), format: "FEISHU_BASE_JSON_GZIP_SNAPSHOT" },
    base: { name: "Fixture", timezone: "Asia/Shanghai", schemaVersion: 5, signaturePresent: true },
    tables: [
      table("contracts", "客户合同信息表", "unused", [
        field("contractUnit", "单位名称", 21), field("contractStandard", "标准", 21), field("date", "签订时间", 5), field("amount", "合同金额", 2), field("paid", "已支付金额", 2),
        field("contact", "合同联系人"), field("phone", "电话", 13), field("email", "邮箱"), field("notes", "备注"), field("attachment", "附件", 17),
      ], [{ id: "contract1", cells: { contractUnit: cell(["unit1"]), contractStandard: cell(["standard1"]), date: cell(Date.UTC(2026, 0, 1)), amount: cell(100), paid: cell(0), contact: cell(text("联系人A")), phone: cell({ fullPhoneNum: "010-00000001" }), email: cell(text("a@example.test")), notes: cell(null), attachment: cell(null) } }]),
      table("customerMirror", "客户管理表", "name", [field("name", "主字段"), field("source", "来源记录", 18)], [{ id: "cm", cells: { source: cell(["contract1"]) } }]),
      table("contractMirror", "合同管理表", "name", [field("name", "主字段"), field("source", "来源记录", 18)], [{ id: "km", cells: { source: cell(["contract1"]) } }]),
      table("standards", "标准库", "standardName", [field("standardName", "标准名称")], [{ id: "standard1", cells: { standardName: cell(text("标准S")) } }]),
      table("units", "单位基础库", "unitName", [field("unitName", "单位全称")], participantNames.map((name, index) => ({ id: `unit${index + 1}`, cells: { unitName: cell(text(name)) } }))),
      table("participants", "标准参编情况表", "participantUnit", participantFields, participantNames.map((name, index) => ({ id: `participant${index + 1}`, cells: { participantStandard: cell("opt"), participantUnit: cell(text(index === 0 ? "参编\n单位1" : name)), order: cell(null), batch: cell(null), participantNotes: cell(null) } }))),
      table("helpers", "参编名单导入表", "task", helperFields, [
        { id: "helper2", cells: { task: cell(text("batch2")), helperBatch: cell([{ number: 2, sequence: 1 }]), helperStandard: cell("opt"), rawList: cell(text(participantNames.slice(0, 5).join("、"))) } },
        { id: "helper4", cells: { task: cell(text("batch4")), helperBatch: cell([{ number: 4, sequence: 1 }]), helperStandard: cell("opt"), rawList: cell(text(participantNames.slice(5, 10).join("、"))) } },
        { id: "helper5", cells: { task: cell(text("batch5")), helperBatch: cell([{ number: 5, sequence: 1 }]), helperStandard: cell("opt"), rawList: cell(text(participantNames.slice(10, 13).join("、"))) } },
      ]),
    ],
    automations: [], forms: [], extraInfoKeys: [],
  };
}

function resolution(snapshot: LegacySnapshot, service: MigrationResolutionService): MigrationResolutionFile {
  const preview = new LegacyMapper().map(snapshot);
  const decisions = service.catalog(snapshot, preview).map((item): MigrationResolutionDecision => {
    if (item.decision === "KEEP_AS_CONTRACT_FIELD") return { manualReviewItemId: item.manualReviewItemId, decision: item.decision, sourceFieldId: item.sourceFieldId!, targetField: item.targetField!, evidence: "Approved contract-level preservation" };
    if (item.decision === "APPROVE_EVIDENCE_BASED_CLASSIFICATION") return { manualReviewItemId: item.manualReviewItemId, decision: item.decision, expectedFormal: 1, expectedTest: 0, expectedUnknown: 0, evidence: "Approved positive evidence classification" };
    const sourceRecordId = item.sourceRecordId!;
    return { manualReviewItemId: item.manualReviewItemId, decision: "SET_PARTICIPANT_ORDER", sourceRecordId, order: Number(sourceRecordId.replace("participant", "")), orderSource: item.expectedOrderSource!, evidence: "Bound sanitized order evidence" };
  });
  return {
    sourceFingerprint: snapshot.fingerprint.sha256,
    mappingVersion: LEGACY_MIGRATION_MAPPING_VERSION,
    targetSchemaFingerprint: TARGET_SCHEMA_FINGERPRINT,
    decisionVersion: "sanitized-v1",
    generatedAt: "2026-08-11T00:00:00.000Z",
    approvedAt: "2026-08-11T00:00:00.000Z",
    expectedCounts: {
      formalContracts: 1,
      testContracts: 0,
      unknownContracts: 0,
      readyContracts: 1,
      readyParticipants: 14,
      participantsWithNoContract: 13,
      participantsWithOneContract: 1,
      participantsWithMultipleContracts: 0,
      activeRelationEdges: 1,
      contractContactNonblank: 1,
      phoneNonblank: 1,
      emailNonblank: 1,
    },
    relationExpectation: {
      status: "RELATION_EXPECTATION_REVISED",
      reason: "Sanitized wrapped identity produces one approved deterministic exact match.",
      provisional: { participantsWithNoContract: 14, participantsWithOneContract: 0, participantsWithMultipleContracts: 0, activeRelationEdges: 0 },
      approved: { participantsWithNoContract: 13, participantsWithOneContract: 1, participantsWithMultipleContracts: 0, activeRelationEdges: 1 },
      normalizationDerivedNewExactMatches: 1,
      normalizationDerivedParticipantSourceRecordIds: ["participant1"],
    },
    decisions,
  };
}

describe("Legacy migrationA.3 migration resolution", () => {
  it("applies a complete explicit 1..14 order and binds the migration identity", () => {
    const snapshot = fixture();
    const service = new MigrationResolutionService();
    const unresolved = new LegacyMapper().map(snapshot);
    const input = resolution(snapshot, service);
    const resolved = service.apply(snapshot, unresolved, input);
    expect(resolved).toMatchObject({ status: "PREVIEW_READY", resolutionApplied: true, decisionVersion: "sanitized-v1" });
    expect(resolved.counts).toMatchObject({ participantsReady: 14, participantsReview: 0, manualReviewItems: 0 });
    expect(resolved.participants.map((row) => row.target.participantOrder)).toEqual(Array.from({ length: 14 }, (_, index) => index + 1));
    expect(resolved.participants.slice(0, 13).every((row) => row.issues.some((issue) => issue.details?.orderSource === "LEGACY_HELPER_DETERMINISTIC"))).toBe(true);
    expect(resolved.participants[13]?.issues).toContainEqual(expect.objectContaining({ details: expect.objectContaining({ orderSource: "HUMAN_APPROVED_APPEND" }) }));
    const fingerprint = migrationResolutionFingerprint(input);
    expect(resolved.resolutionFingerprint).toBe(fingerprint);
    expect(resolved.migrationRunId).toBe(migrationRunId(snapshot.fingerprint.sha256, fingerprint));
  });

  it.each([
    ["source fingerprint", (value: MigrationResolutionFile) => { value.sourceFingerprint = "b".repeat(64); }],
    ["mapping version", (value: MigrationResolutionFile) => { value.mappingVersion = "obsolete"; }],
    ["duplicate order", (value: MigrationResolutionFile) => { const order = value.decisions.filter((item) => item.decision === "SET_PARTICIPANT_ORDER"); (order[13] as Extract<MigrationResolutionDecision, { decision: "SET_PARTICIPANT_ORDER" }>).order = 13; }],
    ["unknown record", (value: MigrationResolutionFile) => { const order = value.decisions.find((item) => item.decision === "SET_PARTICIPANT_ORDER") as Extract<MigrationResolutionDecision, { decision: "SET_PARTICIPANT_ORDER" }>; order.sourceRecordId = "unknown"; }],
    ["omitted decision", (value: MigrationResolutionFile) => { value.decisions.pop(); }],
    ["duplicate decision", (value: MigrationResolutionFile) => { value.decisions.push(structuredClone(value.decisions[0]!)); }],
    ["stale relation expectation", (value: MigrationResolutionFile) => { value.expectedCounts.activeRelationEdges = 0; value.relationExpectation.approved.activeRelationEdges = 0; }],
    ["unknown normalization-derived source", (value: MigrationResolutionFile) => { value.relationExpectation.normalizationDerivedParticipantSourceRecordIds = ["unknown"]; }],
  ])("rejects %s without partial application", (_label, mutate) => {
    const snapshot = fixture();
    const service = new MigrationResolutionService();
    const unresolved = new LegacyMapper().map(snapshot);
    const input = resolution(snapshot, service);
    mutate(input);
    expect(() => service.apply(snapshot, unresolved, input)).toThrow("MIGRATION_RESOLUTION_INVALID");
    expect(unresolved.participants.every((row) => row.status === "REVIEW")).toBe(true);
  });
});
