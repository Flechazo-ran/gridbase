import { sanitizeCsvCellForSpreadsheet } from "./export.service";

describe("sanitizeCsvCellForSpreadsheet", () => {
  it.each(["=1+1", "+CMD", "-CMD", "@SUM(1,2)", "  =1+1", "\tSUM", "\rSUM"])(
    "prefixes dangerous text %p",
    (value) => expect(sanitizeCsvCellForSpreadsheet(value)).toBe(`'${value}`),
  );

  it.each(["普通文本", "1-2", "2026-08-10", "safe@example.test"])(
    "keeps safe text %p",
    (value) => expect(sanitizeCsvCellForSpreadsheet(value)).toBe(value),
  );
});
