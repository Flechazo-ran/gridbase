import type { Prisma } from "../../generated/prisma/client";
import type { RecordField, StoredRecord } from "../records/records.repository";
import { FormulaEvaluationService } from "./formula-evaluation.service";

const TABLE_ID = "00000000-0000-4000-8000-000000000100";
const NUMBER_ID = "00000000-0000-4000-8000-000000000101";
const SELECT_ID = "00000000-0000-4000-8000-000000000102";
const FORMULA_A = "00000000-0000-4000-8000-000000000103";
const FORMULA_B = "00000000-0000-4000-8000-000000000104";
const ERROR_FORMULA = "00000000-0000-4000-8000-000000000105";

function field(id: string, fieldType: string, config: Prisma.JsonValue = {}, options: Array<Record<string, unknown>> = []): RecordField {
  const timestamp = new Date("2026-08-10T00:00:00.000Z");
  return {
    id, tableId: TABLE_ID, name: id, fieldType, position: 0, required: false,
    readonly: fieldType === "formula", uniqueValue: false, config, createdAt: timestamp,
    updatedAt: timestamp, deletedAt: null, options,
  } as unknown as RecordField;
}

function record(id: string, data: Prisma.JsonValue): StoredRecord {
  const timestamp = new Date("2026-08-10T00:00:00.000Z");
  return {
    id, tableId: TABLE_ID, data, version: 1n, createdById: null, updatedById: null,
    createdAt: timestamp, updatedAt: timestamp, deletedAt: null,
    table: { id: TABLE_ID, name: "Test", primaryFieldId: NUMBER_ID, deletedAt: null },
  } as StoredRecord;
}

describe("FormulaEvaluationService", () => {
  const service = new FormulaEvaluationService();
  const fields = [
    field(NUMBER_ID, "number", { precision: 0 }),
    field(SELECT_ID, "single_select", {}, [{
      id: "00000000-0000-4000-8000-000000000109", fieldId: SELECT_ID,
      label: "历史选项", color: null, position: 0, createdAt: new Date(), updatedAt: new Date(), deletedAt: new Date(),
    }]),
    field(FORMULA_A, "formula", { expression: `FIELD("${NUMBER_ID}") * 2`, resultType: "number", precision: 0 }),
    field(FORMULA_B, "formula", { expression: `FIELD("${FORMULA_A}") + 1`, resultType: "currency", currency: "CNY", precision: 2 }),
    field(ERROR_FORMULA, "formula", { expression: `FIELD("${NUMBER_ID}") / 0`, resultType: "number", precision: 0 }),
  ];

  it("compiles each Formula once per materialization and evaluates chains in topological order", () => {
    expect(service.compileCount(fields)).toBe(3);
    const materialized = service.materialize([
      record("00000000-0000-4000-8000-000000000201", { [NUMBER_ID]: 3 }),
      record("00000000-0000-4000-8000-000000000202", { [NUMBER_ID]: 5 }),
    ], fields);
    expect(materialized.get("00000000-0000-4000-8000-000000000201")?.values).toMatchObject({ [FORMULA_A]: 6, [FORMULA_B]: 7 });
    expect(materialized.get("00000000-0000-4000-8000-000000000202")?.values).toMatchObject({ [FORMULA_A]: 10, [FORMULA_B]: 11 });
  });

  it("isolates per-record runtime errors as null without failing other formulas", () => {
    const materialized = service.materialize([record("00000000-0000-4000-8000-000000000203", { [NUMBER_ID]: 4 })], fields)
      .get("00000000-0000-4000-8000-000000000203")!;
    expect(materialized.values[ERROR_FORMULA]).toBeNull();
    expect(materialized.errors[ERROR_FORMULA]).toEqual({ code: "FORMULA_DIVISION_BY_ZERO", message: "除数不能为 0" });
    expect(materialized.values[FORMULA_A]).toBe(8);
  });

  it("uses historical single-select labels and treats missing options as NULL", () => {
    const optionId = "00000000-0000-4000-8000-000000000109";
    const formula = field(FORMULA_A, "formula", { expression: `FIELD("${SELECT_ID}") & "!"`, resultType: "text" });
    const known = service.materialize([record("00000000-0000-4000-8000-000000000204", { [SELECT_ID]: optionId })], [fields[1]!, formula]);
    expect(known.get("00000000-0000-4000-8000-000000000204")?.values[FORMULA_A]).toBe("历史选项!");
    const missing = service.materialize([record("00000000-0000-4000-8000-000000000205", { [SELECT_ID]: "00000000-0000-4000-8000-000000000199" })], [fields[1]!, formula]);
    expect(missing.get("00000000-0000-4000-8000-000000000205")?.values[FORMULA_A]).toBe("!");
  });

  it("normalizes date results without mutating stored record data", () => {
    const dateId = "00000000-0000-4000-8000-000000000106";
    const formula = field(FORMULA_A, "formula", { expression: `FIELD("${dateId}")`, resultType: "date", includeTime: false, format: "YYYY-MM-DD" });
    const stored = record("00000000-0000-4000-8000-000000000206", { [dateId]: "2026-08-10" });
    expect(service.materialize([stored], [field(dateId, "date", { includeTime: false, format: "YYYY-MM-DD" }), formula]).get(stored.id)?.values[FORMULA_A]).toBe("2026-08-10");
    expect(stored.data).toEqual({ [dateId]: "2026-08-10" });
  });
});
