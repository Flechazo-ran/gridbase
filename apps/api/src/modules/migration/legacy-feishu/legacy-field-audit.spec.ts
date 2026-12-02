import { auditLegacyFields } from "./legacy-field-audit";
import type { LegacySnapshot } from "./migration.types";

describe("Legacy migration Legacy field audit", () => {
  it("classifies every field and redacts material field samples", () => {
    const snapshot = {
      fingerprint: { absolutePath: "/private/fixture.base", size: 1, modifiedAt: new Date(0).toISOString(), modifiedAtEpochMs: 0, sha256: "a".repeat(64), format: "FEISHU_BASE_JSON_GZIP_SNAPSHOT" },
      base: { name: "Fixture", timezone: "Asia/Shanghai", schemaVersion: 5, signaturePresent: true },
      tables: [{
        id: "contracts", name: "客户合同信息表", primaryFieldId: "primary", views: [], recordMeta: {}, schemaVersion: 5, revision: 1,
        fields: [
          { id: "amount", name: "合同金额", type: 2, property: {}, isPrimary: false },
          { id: "email", name: "邮箱", type: 1, property: {}, isPrimary: false },
          { id: "unknown", name: "未来字段", type: 1, property: {}, isPrimary: false },
        ],
        records: [{ id: "record", cells: { amount: { value: 100 }, email: { value: [{ text: "owner@example.com" }] }, unknown: { value: "138 0013 8000" } } }],
      }], automations: [], forms: [], extraInfoKeys: [],
    } satisfies LegacySnapshot;
    const audits = auditLegacyFields(snapshot);
    expect(audits.map((item) => item.disposition)).toEqual(["MAPPED", "MAPPED", "UNMAPPED_FIELD"]);
    expect(audits[1]).toMatchObject({ targetTable: "客户合同信息表", targetField: "邮箱" });
    expect(audits[1]).toMatchObject({ nonblankCount: 1, sampleSanitized: ["[REDACTED_EMAIL]"] });
    expect(audits[2]).toMatchObject({ nonblankCount: 1, sampleSanitized: ["[REDACTED_PHONE]"] });
  });
});
