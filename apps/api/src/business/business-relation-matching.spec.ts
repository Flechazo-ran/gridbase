import { normalizeBusinessRelationText, relationCandidates } from "./business-relation-matching";

describe("business relation matching", () => {
  const primary = "primary-field";
  const record = (id: string, label: string) => ({ id, data: { [primary]: label } });

  it("normalizes harmless whitespace, CRLF and Unicode spaces", () => {
    expect(normalizeBusinessRelationText("\u3000ABC\r\n公司\u00a0")).toBe("abc 公司");
  });

  it("returns one exact or uniquely normalized match", () => {
    expect(relationCandidates([record("1", "示范理工大学")], primary, " 示范理工大学\u3000")).toEqual([
      { id: "1", label: "示范理工大学" },
    ]);
  });

  it("prefers an exact match when a normalized duplicate also exists", () => {
    expect(relationCandidates([
      record("exact", "ABC公司"),
      record("normalized", " ABC公司 "),
    ], primary, "ABC公司")).toEqual([
      { id: "exact", label: "ABC公司" },
    ]);
  });

  it("does not guess zero matches", () => {
    expect(relationCandidates([record("1", "北京研究院")], primary, "北京有限公司")).toEqual([]);
  });

  it("surfaces multiple normalized candidates", () => {
    expect(relationCandidates([
      record("1", "ABC公司"),
      record("2", " ABC公司 "),
    ], primary, "ABC公司 ")).toHaveLength(2);
  });
});
