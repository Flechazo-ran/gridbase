import { classifyRecord, dateOnly, normalizeEntityText, normalizedMatchKey, normalizedTextValue, richText } from "./legacy-normalizer";

describe("Legacy migration Legacy normalization", () => {
  it("uses only frozen deterministic normalization", () => {
    expect(normalizeEntityText("  ＡＣＭＥ\r\n单位  ").normalized).toBe("ACME单位");
    expect(normalizeEntityText("示范机构有限 \n公司").normalized).toBe("示范机构有限公司");
    expect(normalizedMatchKey("AcMe")).toBe(normalizedMatchKey("acme"));
    expect(normalizedMatchKey("北京ABC有限公司")).not.toBe(normalizedMatchKey("北京ABC有限责任公司"));
    expect(richText([{ type: "text", text: "A" }, { type: "text", text: "B" }])).toBe("AB");
    expect(normalizedTextValue({ fullPhoneNum: " ０１０-00000001 " })).toEqual({ raw: " ０１０-00000001 ", normalized: "010-00000001" });
  });

  it("classifies test/formal/unknown records without inference", () => {
    expect(classifyRecord({
      identityValues: ["正式单位", "正式标准"],
      formalEvidence: ["SOURCE_OF_TRUTH_ROW", "REFERENCE_RESOLVED"],
      formalEvidenceComplete: true,
    }).classification).toBe("FORMAL");
    expect(classifyRecord({
      identityValues: ["TEST unit", "standard"],
      formalEvidence: ["SOURCE_OF_TRUTH_ROW"],
      formalEvidenceComplete: true,
    }).classification).toBe("TEST");
    expect(classifyRecord({
      identityValues: ["正式单位", "正式标准"],
      formalEvidence: [],
      formalEvidenceComplete: false,
    })).toMatchObject({ classification: "UNKNOWN", reason: expect.stringContaining("禁止") });
    expect(classifyRecord({
      identityValues: ["", "standard"],
      formalEvidence: [],
      formalEvidenceComplete: false,
    }).classification).toBe("UNKNOWN");
  });

  it("converts timestamps using the declared timezone", () => {
    expect(dateOnly(Date.UTC(2026, 0, 1, 16), "Asia/Shanghai")).toBe("2026-01-02");
  });
});
