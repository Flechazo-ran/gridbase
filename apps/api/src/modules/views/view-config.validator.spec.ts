import { ApiException } from "../../common/api.exception";
import { ViewConfigValidator } from "./view-config.validator";

const fields = [
  { id: "field-a", position: 0, fieldType: "text" },
  { id: "field-b", position: 1, fieldType: "currency" },
];

describe("ViewConfigValidator", () => {
  const validator = new ViewConfigValidator();

  it("normalizes defaults and preserves partial field order", () => {
    expect(validator.normalize({ fieldOrder: ["field-b"] }, fields)).toEqual({
      filterConjunction: "all",
      hiddenFieldIds: [],
      fieldOrder: ["field-b"],
      columnWidths: {},
      frozenFieldIds: [],
      searchMode: "results_only",
      fillRules: [],
      groupAggregations: {},
      expandedGroupKeys: [],
      showGroupRecordCount: true,
    });
  });

  it("ignores a legacy density preference instead of persisting it", () => {
    expect(validator.normalize({ density: "comfortable", fieldOrder: [] }, fields)).not.toHaveProperty("density");
  });

  it.each([
    { input: { unexpected: true }, label: "unknown config key" },
    { input: { hiddenFieldIds: ["other"] }, label: "cross-table field" },
    { input: { columnWidths: { "field-a": 79 } }, label: "width bounds" },
    { input: { fieldOrder: ["field-b"], frozenFieldIds: ["field-a"] }, label: "frozen prefix" },
  ])("rejects $label", ({ input }) => {
    expect(() => validator.normalize(input, fields)).toThrow(ApiException);
  });
});
