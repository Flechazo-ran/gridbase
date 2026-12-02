import { HttpStatus } from "@nestjs/common";

import { FieldConfigValidator } from "./field-config.validator";
import { FormulaFieldConfigValidator } from "../formulas/formula-field-config.validator";

describe("FieldConfigValidator", () => {
  const validator = new FieldConfigValidator(new FormulaFieldConfigValidator());

  it.each(["text", "long_text", "checkbox", "single_select", "multi_select"] as const)(
    "normalizes %s to an empty config",
    (fieldType) => {
      expect(validator.normalize(fieldType)).toEqual({});
    },
  );

  it("normalizes number, currency, and date defaults", () => {
    expect(validator.normalize("number")).toEqual({ precision: 0 });
    expect(validator.normalize("currency")).toEqual({
      currency: "CNY",
      precision: 2,
    });
    expect(validator.normalize("date")).toEqual({
      includeTime: false,
      format: "YYYY-MM-DD",
    });
  });

  it("normalizes and strictly validates attachment configuration", () => {
    expect(validator.normalize("attachment")).toEqual({ multiple: true, maxFiles: 10 });
    expect(validator.normalize("attachment", { multiple: false, maxFiles: 1 })).toEqual({ multiple: false, maxFiles: 1 });
    expect(validator.normalize("attachment", { multiple: true, maxFiles: 4 })).toEqual({ multiple: true, maxFiles: 4 });
    for (const config of [
      { multiple: false, maxFiles: 2 },
      { multiple: "yes", maxFiles: 1 },
      { multiple: true, maxFiles: 0 },
      { multiple: true, maxFiles: 11 },
      { multiple: true, maxFiles: 2, extra: true },
    ]) {
      expect(() => validator.normalize("attachment", config)).toThrow(
        expect.objectContaining({ response: expect.objectContaining({ code: "INVALID_FIELD_CONFIG" }) }),
      );
    }
  });

  it("validates relation configuration and allows self relations", () => {
    const targetTableId = "11111111-1111-4111-8111-111111111111";
    expect(validator.normalize("relation", { targetTableId, multiple: false })).toEqual({ targetTableId, multiple: false });
    expect(validator.normalize("relation", { targetTableId, multiple: true })).toEqual({ targetTableId, multiple: true });
    for (const config of [{ multiple: false }, { targetTableId, multiple: "yes" }, { targetTableId, multiple: false, extra: true }]) {
      expect(() => validator.normalize("relation", config)).toThrow(expect.objectContaining({ status: HttpStatus.BAD_REQUEST }));
    }
  });

  it("delegates Formula config to the strict Formula validator", () => {
    const expression = 'FIELD("11111111-1111-4111-8111-111111111111") * 2';
    expect(validator.normalize("formula", { expression, resultType: "currency" })).toEqual({
      expression,
      resultType: "currency",
      currency: "CNY",
      precision: 2,
    });
    expect(() => validator.normalize("formula", { expression, resultType: "text", precision: 2 })).toThrow(
      expect.objectContaining({ response: expect.objectContaining({ code: "INVALID_FORMULA_CONFIG" }) }),
    );
  });

  it("accepts only the frozen numeric ranges", () => {
    expect(validator.normalize("number", { precision: 10 })).toEqual({
      precision: 10,
    });
    expect(
      validator.normalize("currency", { currency: "USD", precision: 6 }),
    ).toEqual({ currency: "USD", precision: 6 });

    for (const config of [
      { precision: -1 },
      { precision: 11 },
      { precision: 1.5 },
      { precision: "2" },
    ]) {
      expect(() => validator.normalize("number", config)).toThrow(
        expect.objectContaining({ status: HttpStatus.BAD_REQUEST }),
      );
    }
  });

  it("validates currency and date shapes", () => {
    expect(
      validator.normalize("date", {
        includeTime: true,
        format: "YYYY/MM/DD",
      }),
    ).toEqual({ includeTime: true, format: "YYYY/MM/DD" });

    for (const [fieldType, config] of [
      ["currency", { currency: "cny" }],
      ["currency", { currency: "USDT" }],
      ["currency", { precision: 7 }],
      ["date", { includeTime: "yes" }],
      ["date", { format: "DD-MM-YYYY" }],
    ] as const) {
      expect(() => validator.normalize(fieldType, config)).toThrow(
        expect.objectContaining({ status: HttpStatus.BAD_REQUEST }),
      );
    }
  });

  it("rejects unknown keys and non-object input", () => {
    for (const input of [{ arbitrary: true }, [], null, "config"]) {
      expect(() => validator.normalize("text", input)).toThrow(
        expect.objectContaining({
          response: expect.objectContaining({ code: "INVALID_FIELD_CONFIG" }),
        }),
      );
    }
  });

  it("normalizes strict Lookup and Rollup configurations", () => {
    const relationFieldId = "11111111-1111-4111-8111-111111111111";
    const targetFieldId = "22222222-2222-4222-8222-222222222222";
    expect(validator.normalize("lookup", { relationFieldId, targetFieldId })).toEqual({ relationFieldId, targetFieldId });
    expect(validator.normalize("rollup", { relationFieldId, aggregation: "count" })).toEqual({ relationFieldId, aggregation: "count" });
    expect(validator.normalize("rollup", { relationFieldId, targetFieldId, aggregation: "average" })).toEqual({ relationFieldId, targetFieldId, aggregation: "average" });
  });

  it("rejects malformed or inapplicable Lookup/Rollup keys", () => {
    const relationFieldId = "11111111-1111-4111-8111-111111111111";
    const targetFieldId = "22222222-2222-4222-8222-222222222222";
    for (const [fieldType, config, code] of [
      ["lookup", { relationFieldId }, "INVALID_LOOKUP_CONFIG"],
      ["lookup", { relationFieldId, targetFieldId, extra: true }, "INVALID_LOOKUP_CONFIG"],
      ["rollup", { relationFieldId, aggregation: "median" }, "INVALID_ROLLUP_CONFIG"],
      ["rollup", { relationFieldId, targetFieldId, aggregation: "count" }, "INVALID_ROLLUP_CONFIG"],
      ["rollup", { relationFieldId, aggregation: "sum" }, "INVALID_ROLLUP_CONFIG"],
    ] as const) {
      expect(() => validator.normalize(fieldType, config)).toThrow(
        expect.objectContaining({ response: expect.objectContaining({ code }) }),
      );
    }
  });
});
