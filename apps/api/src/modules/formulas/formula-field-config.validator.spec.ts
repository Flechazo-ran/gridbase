import { HttpStatus } from "@nestjs/common";

import { FormulaFieldConfigValidator } from "./formula-field-config.validator";

describe("FormulaFieldConfigValidator", () => {
  const validator = new FormulaFieldConfigValidator();
  const expression = 'FIELD("00000000-0000-4000-8000-000000000001")';

  it("normalizes every result type with stable defaults", () => {
    expect(validator.normalize({ expression, resultType: "text" })).toEqual({ expression, resultType: "text" });
    expect(validator.normalize({ expression, resultType: "number" })).toEqual({ expression, resultType: "number", precision: 0 });
    expect(validator.normalize({ expression, resultType: "currency" })).toEqual({ expression, resultType: "currency", currency: "CNY", precision: 2 });
    expect(validator.normalize({ expression, resultType: "date" })).toEqual({ expression, resultType: "date", includeTime: false, format: "YYYY-MM-DD" });
    expect(validator.normalize({ expression, resultType: "checkbox" })).toEqual({ expression, resultType: "checkbox" });
  });

  it("accepts only the result-specific format keys", () => {
    expect(validator.normalize({ expression, resultType: "number", precision: 10 })).toMatchObject({ precision: 10 });
    expect(validator.normalize({ expression, resultType: "currency", currency: "USD", precision: 6 })).toMatchObject({ currency: "USD", precision: 6 });
    expect(validator.normalize({ expression, resultType: "date", includeTime: true, format: "YYYY/MM/DD" })).toMatchObject({ includeTime: true, format: "YYYY/MM/DD" });
    for (const config of [
      { expression, resultType: "text", precision: 2 },
      { expression, resultType: "number", currency: "CNY" },
      { expression, resultType: "checkbox", includeTime: false },
      { expression, resultType: "date", precision: 2 },
    ]) expect(() => validator.normalize(config)).toThrow(expect.objectContaining({ status: HttpStatus.BAD_REQUEST }));
  });

  it("rejects invalid shape, expression, formats, and unknown keys", () => {
    for (const config of [
      null, [], {}, { expression: "", resultType: "text" },
      { expression: "1", resultType: "relation" },
      { expression, resultType: "number", precision: -1 },
      { expression, resultType: "number", precision: 11 },
      { expression, resultType: "currency", currency: "usd" },
      { expression, resultType: "currency", precision: 7 },
      { expression, resultType: "date", includeTime: "yes" },
      { expression, resultType: "date", format: "DD-MM-YYYY" },
      { expression, resultType: "text", unexpected: true },
    ]) expect(() => validator.normalize(config)).toThrow(expect.objectContaining({ response: expect.objectContaining({ code: "INVALID_FORMULA_CONFIG" }) }));
  });
});
