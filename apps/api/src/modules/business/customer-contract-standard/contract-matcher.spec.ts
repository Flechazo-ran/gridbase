import { matchContracts } from "./contract-matcher";

const contract = (id: string, customerUnit: string, standardName: string, signedDate: string | null) => ({
  id,
  customerUnit,
  standardName,
  signedDate,
  contractAmount: 1,
});

describe("matchContracts", () => {
  it("supports zero and one exact match", () => {
    const candidates = [contract("one", "测试单位A", "标准A", "2026-01-01")];
    expect(matchContracts("测试单位B", "标准A", candidates)).toEqual([]);
    expect(matchContracts("测试单位A", "标准A", candidates).map((item) => item.id)).toEqual(["one"]);
  });

  it("returns all exact normalized matches in deterministic order", () => {
    expect(matchContracts(" 测试单位A ", "标准A", [
      contract("b", "测试单位A", "标准A", "2026-02-01"),
      contract("a", "测试单位Ａ", "标准Ａ", "2026-01-01"),
      contract("c", "测试单位A", "标准B", "2026-01-01"),
    ]).map((item) => item.id)).toEqual(["a", "b"]);
  });

  it("matches Latin case and whitespace but never crosses either key", () => {
    const candidates = [
      contract("same", "  acme  ", " Standard A ", "2026-01-01"),
      contract("other-unit", "other", "standard a", "2026-01-01"),
      contract("other-standard", "acme", "standard b", "2026-01-01"),
    ];
    expect(matchContracts("ACME", "STANDARD A", candidates).map((item) => item.id)).toEqual(["same"]);
  });

  it("places blank signed dates after dated contracts and uses id as a tie-break", () => {
    const candidates = [
      contract("z", "A", "S", null),
      contract("b", "A", "S", "2026-01-01"),
      contract("a", "A", "S", "2026-01-01"),
    ];
    expect(matchContracts("A", "S", candidates).map((item) => item.id)).toEqual(["a", "b", "z"]);
  });

  it("does not partially or fuzzily match", () => {
    expect(matchContracts("北京ABC有限公司", "标准A", [
      contract("1", "北京ABC有限责任公司", "标准A", null),
      contract("2", "北京ABC有限公司", "标准B", null),
    ])).toEqual([]);
  });
});
