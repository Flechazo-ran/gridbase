import { ApiException } from "../../../common/api.exception";
import { parseParticipantList } from "./participant-parser";

describe("parseParticipantList", () => {
  it("splits the primary delimiter and preserves order", () => {
    expect(parseParticipantList(" 标准Ａ ", " A 、B、 C、")).toEqual({
      normalizedStandardName: "标准A",
      participants: [
        { name: "A", order: 1 },
        { name: "B", order: 2 },
        { name: "C", order: 3 },
      ],
    });
  });

  it("uses non-empty lines when the delimiter is absent", () => {
    expect(parseParticipantList("标准", "A\r\n\n B \nC").participants).toEqual([
      { name: "A", order: 1 },
      { name: "B", order: 2 },
      { name: "C", order: 3 },
    ]);
  });

  it("normalizes accidental wrapped lines inside delimiter tokens", () => {
    expect(parseParticipantList("标准", "测试\n单位A、单位B").participants[0]).toEqual({ name: "测试 单位A", order: 1 });
  });

  it("ignores empty delimiter tokens without changing the remaining order", () => {
    expect(parseParticipantList("标准", "、 A、、B、").participants).toEqual([
      { name: "A", order: 1 },
      { name: "B", order: 2 },
    ]);
  });

  it("rejects oversized input instead of accepting an unbounded batch", () => {
    expect(() => parseParticipantList("标准", "A", { maxTextLength: 0 })).toThrow(ApiException);
    try {
      parseParticipantList("标准", "A", { maxTextLength: 0 });
    } catch (error) {
      expect((error as ApiException).getResponse()).toMatchObject({ code: "BUSINESS_INPUT_TOO_LARGE" });
    }
  });

  it("rejects duplicate input and never silently deduplicates", () => {
    expect(() => parseParticipantList("标准", "A、B、A")).toThrow(ApiException);
    try {
      parseParticipantList("标准", "A、B、A");
    } catch (error) {
      expect((error as ApiException).getResponse()).toMatchObject({ code: "PARTICIPANT_DUPLICATE_IN_INPUT" });
    }
  });
});
