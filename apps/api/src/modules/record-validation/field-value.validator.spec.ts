import { ApiException } from "../../common/api.exception";
import {
  FieldValueValidator,
  type ValueFieldDefinition,
} from "./field-value.validator";

const validator = new FieldValueValidator();

function field(
  overrides: Partial<ValueFieldDefinition> = {},
): ValueFieldDefinition {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    name: "测试字段",
    fieldType: "text",
    required: false,
    readonly: false,
    config: {},
    options: [],
    ...overrides,
  };
}

function expectCode(operation: () => unknown, code: string): void {
  try {
    operation();
    throw new Error("Expected validation to fail");
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(ApiException);
    expect((error as ApiException).getResponse()).toMatchObject({ code });
  }
}

describe("FieldValueValidator", () => {
  it("keeps meaningful text whitespace and normalizes blank text", () => {
    expect(validator.normalize(field(), "  value  ")).toEqual({
      blank: false,
      value: "  value  ",
    });
    expect(validator.normalize(field(), "   ")).toEqual({ blank: true });
    expect(validator.normalize(field({ fieldType: "long_text" }), "line\ntext")).toEqual({
      blank: false,
      value: "line\ntext",
    });
    expectCode(() => validator.normalize(field(), 1), "FIELD_VALIDATION_ERROR");
  });

  it("validates finite safe numbers without rounding", () => {
    const number = field({ fieldType: "number", config: { precision: 2 } });
    expect(validator.normalize(number, -12.34)).toEqual({ blank: false, value: -12.34 });
    expect(validator.normalize(number, null)).toEqual({ blank: true });
    expectCode(() => validator.normalize(number, 1.234), "FIELD_VALIDATION_ERROR");
    expectCode(
      () => validator.normalize(number, Number.MAX_SAFE_INTEGER + 1),
      "FIELD_VALIDATION_ERROR",
    );
    expectCode(() => validator.normalize(number, "1.2"), "FIELD_VALIDATION_ERROR");
  });

  it("applies currency precision while allowing negative values", () => {
    const currency = field({
      fieldType: "currency",
      config: { currency: "CNY", precision: 2 },
    });
    expect(validator.normalize(currency, -9.99)).toEqual({ blank: false, value: -9.99 });
    expect(validator.normalize(currency, 0)).toEqual({ blank: false, value: 0 });
    expectCode(() => validator.normalize(currency, 9.999), "FIELD_VALIDATION_ERROR");
  });

  it("canonicalizes strict dates and timezone-qualified timestamps", () => {
    const date = field({
      fieldType: "date",
      config: { includeTime: false, format: "YYYY/MM/DD" },
    });
    expect(validator.normalize(date, "2026-08-08")).toEqual({
      blank: false,
      value: "2026-08-08",
    });
    expectCode(() => validator.normalize(date, "2026-02-30"), "FIELD_VALIDATION_ERROR");
    expectCode(() => validator.normalize(date, "2026/08/08"), "FIELD_VALIDATION_ERROR");

    const timestamp = field({
      fieldType: "date",
      config: { includeTime: true, format: "YYYY-MM-DD" },
    });
    expect(validator.normalize(timestamp, "2026-08-08T20:30:00+08:00")).toEqual({
      blank: false,
      value: "2026-08-08T12:30:00.000Z",
    });
    expectCode(
      () => validator.normalize(timestamp, "2026-08-08T20:30:00"),
      "FIELD_VALIDATION_ERROR",
    );
  });

  it("accepts only boolean checkbox values and treats false as nonblank", () => {
    const checkbox = field({ fieldType: "checkbox" });
    expect(validator.normalize(checkbox, false)).toEqual({ blank: false, value: false });
    expect(validator.normalize(checkbox, true)).toEqual({ blank: false, value: true });
    expectCode(() => validator.normalize(checkbox, "false"), "FIELD_VALIDATION_ERROR");
  });

  it("stores active single-select Option UUIDs and protects deleted history", () => {
    const activeId = "22222222-2222-4222-8222-222222222222";
    const deletedId = "33333333-3333-4333-8333-333333333333";
    const select = field({
      fieldType: "single_select",
      options: [
        { id: activeId, position: 0, createdAt: new Date(0), deletedAt: null },
        { id: deletedId, position: 1, createdAt: new Date(1), deletedAt: new Date() },
      ],
    });
    expect(validator.normalize(select, activeId)).toEqual({ blank: false, value: activeId });
    expectCode(() => validator.normalize(select, deletedId), "FIELD_OPTION_NOT_FOUND");
    expect(validator.normalize(select, deletedId, {
      allowExistingDeletedOptionIds: new Set([deletedId]),
    })).toEqual({ blank: false, value: deletedId });
  });

  it("rejects duplicate multi-select values and stores canonical option order", () => {
    const first = "44444444-4444-4444-8444-444444444444";
    const second = "55555555-5555-4555-8555-555555555555";
    const multi = field({
      fieldType: "multi_select",
      options: [
        { id: first, position: 0, createdAt: new Date(0), deletedAt: null },
        { id: second, position: 1, createdAt: new Date(1), deletedAt: null },
      ],
    });
    expect(validator.normalize(multi, [second, first])).toEqual({
      blank: false,
      value: [first, second],
    });
    expect(validator.normalize(multi, [])).toEqual({ blank: true });
    expectCode(() => validator.normalize(multi, [first, first]), "FIELD_VALIDATION_ERROR");
  });

  it("enforces required, readonly, and relation/deferred-type boundaries", () => {
    expectCode(
      () => validator.normalize(field({ required: true }), null),
      "REQUIRED_FIELD_MISSING",
    );
    expectCode(
      () => validator.normalize(field({ readonly: true }), "value"),
      "READONLY_FIELD_WRITE",
    );
    expectCode(() => validator.normalize(field({ fieldType: "relation" }), "value"), "FIELD_VALIDATION_ERROR");
    expectCode(() => validator.normalize(field({ fieldType: "lookup" }), "value"), "FIELD_TYPE_NOT_WRITABLE");
  });
});
