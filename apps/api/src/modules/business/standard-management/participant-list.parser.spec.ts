import { parseParticipantNames } from "./participant-list.parser";

const names = (value: string): string[] => parseParticipantNames(value).names;

describe("parseParticipantNames", () => {
  it.each([
    ["中文顿号", "单位A、单位B、单位C"],
    ["中文逗号", "单位A，单位B，单位C"],
    ["英文逗号", "单位A,单位B,单位C"],
    ["中英文分号", "单位A；单位B;单位C"],
  ])("supports %s", (_label, input) => {
    expect(names(input)).toEqual(["单位A", "单位B", "单位C"]);
  });

  it("uses newlines as delimiters only when no strong delimiter exists", () => {
    expect(names("单位A\n单位B\n单位C")).toEqual(["单位A", "单位B", "单位C"]);
  });

  it("joins PDF and Word wrapped lines before strong-delimiter splitting", () => {
    expect(names("示范集团安全环保技术研究院有限\n公司、示范控制技术股份有限公司")).toEqual([
      "示范集团安全环保技术研究院有限公司",
      "示范控制技术股份有限公司",
    ]);
  });

  it("does not split punctuation inside Chinese or ASCII parentheses", () => {
    expect(names("示范部计算机与微电子发展研究中心（示范软件评测中心）、示范自动化（中国）有限公司")).toEqual([
      "示范部计算机与微电子发展研究中心（示范软件评测中心）",
      "示范自动化（中国）有限公司",
    ]);
    expect(names("测试机构(华东,总部)、单位B")).toEqual(["测试机构(华东,总部)", "单位B"]);
  });

  it("keeps the first duplicate in source order and reports later occurrences", () => {
    expect(parseParticipantNames("单位A、单位B、单位A")).toEqual({
      names: ["单位A", "单位B"],
      entries: [
        { originalName: "单位A", cleanedName: "单位A", duplicateInput: false },
        { originalName: "单位B", cleanedName: "单位B", duplicateInput: false },
        { originalName: "单位A", cleanedName: "单位A", duplicateInput: true },
      ],
      duplicateInputCount: 1,
    });
  });

  it("removes blank fragments, edge delimiters, and terminal sentence punctuation", () => {
    expect(names(" 、、 单位A 、 ； 单位B。 ；； ")).toEqual(["单位A", "单位B"]);
  });

  it("parses the frozen 17-unit wrapped-text fixture without broken names", () => {
    const fixture = [
      "示范自动化研究所、示范集团安全环保技术研究院有限 ",
      "公司、示范网络安全等级测评有限公司、示范控制技术股份有限公司、示范智深控制技术有限公司、 ",
      "示范标准科技开发有限公司、示范信息安全研究院有限公司、示范科学院自动化研究所、 ",
      "示范电力工程顾问集团电力设计院有限公司、示范劳动保护科学研究所、示范部计算机 ",
      "与微电子发展研究中心（示范软件评测中心）、示范工业自动化仪表研究院有限公司、示范自动化（中国）有限 ",
      "公司、示范（南京）智能制造技术工程有限公司、示范冶金设计研究院有限公司、示范电气自动 ",
      "化（中国）有限公司、示范智能装备股份有限公司。",
    ].join("\n");
    const result = names(fixture);
    expect(result).toHaveLength(17);
    expect(result).toContain("示范集团安全环保技术研究院有限公司");
    expect(result).toContain("示范部计算机与微电子发展研究中心（示范软件评测中心）");
    expect(result).toContain("示范自动化（中国）有限公司");
    expect(result).toContain("示范电气自动化（中国）有限公司");
  });
});
