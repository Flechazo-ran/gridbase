import type { Prisma } from "../../generated/prisma/client";
import type { AuthUserDto } from "../auth/auth.types";
import { FormulaEvaluationService } from "../formulas/formula-evaluation.service";
import type { PermissionService } from "../permissions/permissions.service";
import type { RecordField, StoredRecord } from "../records/records.repository";
import type { ComputedFieldsRepository } from "./computed-fields.repository";
import { ComputedFieldsService } from "./computed-fields.service";

const SOURCE_TABLE = "00000000-0000-4000-8000-000000001100";
const TARGET_TABLE = "00000000-0000-4000-8000-000000001101";
const SOURCE = "00000000-0000-4000-8000-000000001102";
const TARGET_A = "00000000-0000-4000-8000-000000001103";
const TARGET_B = "00000000-0000-4000-8000-000000001104";
const TARGET_DELETED = "00000000-0000-4000-8000-000000001105";
const RELATION = "00000000-0000-4000-8000-000000001106";
const NUMBER = "00000000-0000-4000-8000-000000001107";
const CHECKBOX = "00000000-0000-4000-8000-000000001108";
const FORMULA = "00000000-0000-4000-8000-000000001109";
const LOOKUP = "00000000-0000-4000-8000-000000001110";
const ROLLUP_COUNT = "00000000-0000-4000-8000-000000001111";
const ROLLUP_NON_EMPTY = "00000000-0000-4000-8000-000000001112";
const ROLLUP_SUM = "00000000-0000-4000-8000-000000001113";
const ROLLUP_AVERAGE = "00000000-0000-4000-8000-000000001114";
const LOOKUP_FORMULA = "00000000-0000-4000-8000-000000001115";
const ERROR_FORMULA = "00000000-0000-4000-8000-000000001116";
const LOOKUP_ERROR = "00000000-0000-4000-8000-000000001117";

const timestamp = new Date("2026-08-10T00:00:00.000Z");
const user = { id: "user", username: "user", displayName: "User", isAdmin: false, mustChangePassword: false } as AuthUserDto;

function field(id: string, tableId: string, fieldType: string, config: Prisma.JsonValue = {}): RecordField {
  return {
    id, tableId, name: id, fieldType, position: 0, required: false,
    readonly: ["formula", "lookup", "rollup"].includes(fieldType), uniqueValue: false,
    config, createdAt: timestamp, updatedAt: timestamp, deletedAt: null, options: [],
  } as unknown as RecordField;
}

function record(id: string, tableId: string, data: Prisma.JsonValue, deletedAt: Date | null = null): StoredRecord {
  return {
    id, tableId, data, version: 1n, createdById: null, updatedById: null,
    createdAt: timestamp, updatedAt: timestamp, deletedAt,
    table: { id: tableId, name: tableId, primaryFieldId: null, deletedAt: null },
  } as StoredRecord;
}

function createService(canView = true) {
  const targetFields = [
    field(NUMBER, TARGET_TABLE, "number", { precision: 0 }),
    field(CHECKBOX, TARGET_TABLE, "checkbox"),
    field(FORMULA, TARGET_TABLE, "formula", { expression: `FIELD("${NUMBER}") * 2`, resultType: "number", precision: 0 }),
    field(ERROR_FORMULA, TARGET_TABLE, "formula", { expression: `FIELD("${NUMBER}") / 0`, resultType: "number", precision: 0 }),
  ];
  const targets = [
    record(TARGET_A, TARGET_TABLE, { [NUMBER]: 10, [CHECKBOX]: false }),
    record(TARGET_B, TARGET_TABLE, { [NUMBER]: 20, [CHECKBOX]: true }),
    record(TARGET_DELETED, TARGET_TABLE, { [NUMBER]: 999, [CHECKBOX]: true }, timestamp),
  ];
  const repository = {
    listEdges: jest.fn().mockResolvedValue([
      { id: "e1", sourceRecordId: SOURCE, sourceFieldId: RELATION, targetRecordId: TARGET_A, position: 0, createdAt: timestamp },
      { id: "e2", sourceRecordId: SOURCE, sourceFieldId: RELATION, targetRecordId: TARGET_DELETED, position: 1, createdAt: timestamp },
      { id: "e3", sourceRecordId: SOURCE, sourceFieldId: RELATION, targetRecordId: TARGET_B, position: 2, createdAt: timestamp },
    ]),
    findRecords: jest.fn().mockResolvedValue(targets),
    listFields: jest.fn().mockResolvedValue(targetFields),
  };
  const permissions = { canViewTable: jest.fn().mockResolvedValue(canView) };
  const service = new ComputedFieldsService(
    repository as unknown as ComputedFieldsRepository,
    permissions as unknown as PermissionService,
    new FormulaEvaluationService(),
  );
  return { repository, service, targetFields };
}

const relation = field(RELATION, SOURCE_TABLE, "relation", { targetTableId: TARGET_TABLE, multiple: true });
const computed = [
  field(LOOKUP, SOURCE_TABLE, "lookup", { relationFieldId: RELATION, targetFieldId: NUMBER }),
  field(ROLLUP_COUNT, SOURCE_TABLE, "rollup", { relationFieldId: RELATION, aggregation: "count" }),
  field(ROLLUP_NON_EMPTY, SOURCE_TABLE, "rollup", { relationFieldId: RELATION, targetFieldId: CHECKBOX, aggregation: "count_non_empty" }),
  field(ROLLUP_SUM, SOURCE_TABLE, "rollup", { relationFieldId: RELATION, targetFieldId: NUMBER, aggregation: "sum" }),
  field(ROLLUP_AVERAGE, SOURCE_TABLE, "rollup", { relationFieldId: RELATION, targetFieldId: NUMBER, aggregation: "average" }),
  field(LOOKUP_FORMULA, SOURCE_TABLE, "lookup", { relationFieldId: RELATION, targetFieldId: FORMULA }),
  field(LOOKUP_ERROR, SOURCE_TABLE, "lookup", { relationFieldId: RELATION, targetFieldId: ERROR_FORMULA }),
];

describe("ComputedFieldsService", () => {
  it("materializes ordered Lookup values and all frozen Rollup semantics in bounded batches", async () => {
    const { repository, service } = createService();
    const state = (await service.materialize(
      [record(SOURCE, SOURCE_TABLE, {})],
      [relation, ...computed],
      user,
    )).get(SOURCE)!;
    expect(state.values).toMatchObject({
      [LOOKUP]: [10, null, 20],
      [ROLLUP_COUNT]: 2,
      [ROLLUP_NON_EMPTY]: 2,
      [ROLLUP_SUM]: 30,
      [ROLLUP_AVERAGE]: 15,
      [LOOKUP_FORMULA]: [20, null, 40],
    });
    expect(state.errors[LOOKUP_ERROR]).toMatchObject({ code: "COMPUTED_TARGET_FORMULA_ERROR" });
    expect(repository.listEdges).toHaveBeenCalledTimes(1);
    expect(repository.findRecords).toHaveBeenCalledTimes(1);
    expect(repository.listFields).toHaveBeenCalledTimes(1);
  });

  it("redacts Lookup, Rollup, and COUNT without fetching target data", async () => {
    const { repository, service } = createService(false);
    const state = (await service.materialize(
      [record(SOURCE, SOURCE_TABLE, {})],
      [relation, ...computed],
      user,
    )).get(SOURCE)!;
    expect(state.access[LOOKUP]).toBe(false);
    expect(state.access[ROLLUP_COUNT]).toBe(false);
    expect(state.values[LOOKUP]).toBeNull();
    expect(state.values[ROLLUP_COUNT]).toBeNull();
    expect(repository.listEdges).not.toHaveBeenCalled();
    expect(repository.findRecords).not.toHaveBeenCalled();
    expect(repository.listFields).not.toHaveBeenCalled();
  });
});
