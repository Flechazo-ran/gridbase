import { LegacyMapper } from "./legacy-mapper";
import type { LegacyField, LegacyRecord, LegacySnapshot, LegacyTableSnapshot } from "./migration.types";

const cell = (value: unknown) => ({ value });
const text = (value: string) => [{ type: "text", text: value }];
const field = (id: string, name: string, type = 1, property: Record<string, unknown> = {}): LegacyField => ({ id, name, type, property, isPrimary: false });
const table = (id: string, name: string, primaryFieldId: string, fields: LegacyField[], records: LegacyRecord[]): LegacyTableSnapshot => ({ id, name, primaryFieldId, fields: fields.map((item) => ({ ...item, isPrimary: item.id === primaryFieldId })), views: [], records, recordMeta: {}, schemaVersion: 5, revision: 1 });

function fixture(): LegacySnapshot {
  const unitFields = [field("unitName", "单位全称")];
  const standardFields = [field("standardName", "标准名称")];
  const contractFields = [field("contractUnit", "单位名称", 21), field("contractStandard", "标准", 21), field("date", "签订时间", 5), field("amount", "合同金额", 2), field("paid", "已支付金额", 2), field("contact", "合同联系人"), field("phone", "电话", 13), field("email", "邮箱"), field("notes", "备注"), field("attachment", "附件", 17)];
  const optionProperty = { options: [{ id: "optA", name: "标准A" }, { id: "optB", name: "标准B" }] };
  const participantFields = [field("participantStandard", "标准名称", 3, optionProperty), field("participantUnit", "参编单位名称"), field("order", "原始顺序", 2), field("batch", "导入批次号"), field("participantNotes", "备注")];
  return {
    fingerprint: { absolutePath: "/private/fixture.base", size: 1, modifiedAt: new Date(0).toISOString(), modifiedAtEpochMs: 0, sha256: "a".repeat(64), format: "FEISHU_BASE_JSON_GZIP_SNAPSHOT" },
    base: { name: "Fixture", timezone: "Asia/Shanghai", schemaVersion: 5, signaturePresent: true },
    tables: [
      table("contracts", "客户合同信息表", "unused", contractFields, [
        { id: "contract1", cells: { contractUnit: cell(["unitA"]), contractStandard: cell(["standardA"]), date: cell(Date.UTC(2026, 0, 1)), amount: cell(100), paid: cell(20), contact: cell(text("联系人A")), phone: cell({ fullPhoneNum: "010-00000001" }), email: cell(text("a@example.test")), notes: cell(text("note")), attachment: cell(null) } },
        { id: "contract2", cells: { contractUnit: cell(["unitA"]), contractStandard: cell(["standardA"]), date: cell(Date.UTC(2026, 1, 1)), amount: cell(50), paid: cell(50), contact: cell(text("联系人B")), phone: cell({ fullPhoneNum: "010-00000002" }), email: cell(null), notes: cell(null), attachment: cell(null) } },
      ]),
      table("customerMirror", "客户管理表", "mirrorPrimary", [field("mirrorPrimary", "主字段"), field("customerSource", "来源记录", 18)], [
        { id: "cm1", cells: { customerSource: cell(["contract1"]) } }, { id: "cm2", cells: { customerSource: cell(["contract2"]) } },
      ]),
      table("contractMirror", "合同管理表", "mirrorPrimary", [field("mirrorPrimary", "主字段"), field("contractSource", "来源记录", 18)], [
        { id: "km1", cells: { contractSource: cell(["contract1"]) } }, { id: "km2", cells: { contractSource: cell(["contract2"]) } },
      ]),
      table("standards", "标准库", "standardName", standardFields, [
        { id: "standardA", cells: { standardName: cell(text("标准A")) } }, { id: "standardB", cells: { standardName: cell(text("标准B")) } },
      ]),
      table("units", "单位基础库", "unitName", unitFields, [{ id: "unitA", cells: { unitName: cell(text("单位A")) } }]),
      table("participants", "标准参编情况表", "participantUnit", participantFields, [
        { id: "participant1", cells: { participantStandard: cell("optA"), participantUnit: cell(text("单位A")), order: cell(1), batch: cell(text("1")), participantNotes: cell(null) } },
        { id: "participant2", cells: { participantStandard: cell("optB"), participantUnit: cell(text("单位X")), order: cell(1), batch: cell(text("1")), participantNotes: cell(null) } },
      ]),
      table("import", "参编名单导入表", "task", [field("task", "导入任务")], []),
    ],
    automations: [], forms: [], extraInfoKeys: [],
  };
}

describe("Legacy migration LegacyMapper", () => {
  it("maps one contract per row and exact-matches all contracts", () => {
    const preview = new LegacyMapper().map(fixture());
    expect(preview.contracts).toHaveLength(2);
    expect(preview.contracts.map((row) => [row.target.contractContact, row.target.phone, row.target.email])).toEqual([
      ["联系人A", "010-00000001", "a@example.test"],
      ["联系人B", "010-00000002", null],
    ]);
    expect(preview.contracts.every((row) => row.sourceRecordFingerprint.match(/^[a-f0-9]{64}$/u))).toBe(true);
    expect(preview.participants[0]?.matchedContractSourceRecordIds).toEqual(["contract1", "contract2"]);
    expect(preview.participants[1]?.matchedContractSourceRecordIds).toEqual([]);
    expect(preview.counts.participantsWithMultipleContracts).toBe(1);
    expect(preview.counts.participantsWithNoContract).toBe(1);
    expect(preview.status).toBe("PREVIEW_READY");
  });

  it("does not fuzzy match and blocks ambiguous participant order without dropping rows", () => {
    const source = fixture();
    const participants = source.tables.find((item) => item.name === "标准参编情况表")!;
    participants.records.push({ id: "participant3", cells: { participantStandard: cell("optB"), participantUnit: cell(text("单位Y")), order: cell(1), batch: cell(text("2")), participantNotes: cell(null) } });
    const preview = new LegacyMapper().map(source);
    expect(preview.participants.filter((row) => row.target.standardName === "标准B").every((row) => row.status === "REVIEW")).toBe(true);
    expect(preview.issues.filter((issue) => issue.code === "PARTICIPANT_ORDER_REVIEW_REQUIRED")).toHaveLength(2);
    expect(preview.participants).toHaveLength(3);
  });

  it("requires review for nonblank unmapped fields and unknown tables with records", () => {
    const source = fixture();
    const contracts = source.tables.find((item) => item.name === "客户合同信息表")!;
    contracts.fields.push(field("future", "未来业务字段"));
    contracts.records[0]!.cells.future = cell(text("business value"));
    source.tables.push(table("unknown", "未知业务表", "name", [field("name", "名称")], [
      { id: "unknown1", cells: { name: cell(text("business row")) } },
    ]));
    const preview = new LegacyMapper().map(source);
    expect(preview.status).toBe("PREVIEW_READY_WITH_MANUAL_REVIEW");
    expect(preview.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "UNMAPPED_FIELD", severity: "REVIEW", entityType: "FIELD" }),
      expect.objectContaining({ code: "UNKNOWN_TABLE", severity: "REVIEW", entityType: "TABLE" }),
    ]));
  });

  it("does not classify a contract as formal when positive provenance evidence is incomplete", () => {
    const source = fixture();
    const mirror = source.tables.find((item) => item.name === "合同管理表")!;
    mirror.records = mirror.records.filter((record) => record.cells.contractSource?.value !== undefined && !(record.cells.contractSource?.value as string[]).includes("contract2"));
    const preview = new LegacyMapper().map(source);
    expect(preview.contracts.find((row) => row.sourceRecordId === "contract2")).toMatchObject({
      classification: "UNKNOWN",
      status: "REVIEW",
      classificationReason: expect.stringContaining("禁止"),
    });
    expect(preview.issues).toContainEqual(expect.objectContaining({ code: "CONTRACT_CLASSIFICATION_UNKNOWN", sourceRecordId: "contract2" }));
  });
});
