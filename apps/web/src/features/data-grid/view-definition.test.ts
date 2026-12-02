import type { GridViewDto } from "@internal-multitable/shared";
import { describe, expect, it } from "vitest";

import { cloneDefinition } from "./view-definition";

const base = {
  config: {
    filterConjunction: "all",
    hiddenFieldIds: ["hidden"],
    fieldOrder: ["visible", "hidden"],
    columnWidths: { visible: 180 },
    frozenFieldIds: ["visible"],
    searchMode: "results_only",
    fillRules: [],
    groupAggregations: {},
  },
  filters: [],
  sorts: [{ fieldId: "visible", direction: "asc" }],
  groups: [],
} as Pick<GridViewDto, "config" | "filters" | "sorts" | "groups">;

describe("cloneDefinition", () => {
  it("clones a complete saved definition without mutating its source", () => {
    const cloned = cloneDefinition(base);
    cloned.config.hiddenFieldIds.push("next");
    cloned.config.columnWidths.visible = 220;
    cloned.sorts[0]!.direction = "desc";

    expect(base.config.hiddenFieldIds).toEqual(["hidden"]);
    expect(base.config.columnWidths).toEqual({ visible: 180 });
    expect(base.sorts[0]?.direction).toBe("asc");
  });

  it.each([undefined, null])(
    "normalizes a legacy hiddenFieldIds value of %s to an empty array",
    (hiddenFieldIds) => {
      const legacy = {
        config: { filterConjunction: "all", hiddenFieldIds },
      } as unknown as Pick<GridViewDto, "config" | "filters" | "sorts" | "groups">;
      expect(cloneDefinition(legacy)).toEqual({
        config: {
          filterConjunction: "all",
          hiddenFieldIds: [],
          fieldOrder: [],
          columnWidths: {},
          frozenFieldIds: [],
          searchMode: "results_only",
          fillRules: [],
          groupAggregations: {},
          expandedGroupKeys: [],
          showGroupRecordCount: true,
        },
        filters: [],
        sorts: [],
        groups: [],
      });
    },
  );

  it("loads an old View with all optional layout and query properties absent", () => {
    const legacy = { config: {} } as unknown as Pick<
      GridViewDto,
      "config" | "filters" | "sorts" | "groups"
    >;
    expect(cloneDefinition(legacy).config).toEqual({
      filterConjunction: "all",
      hiddenFieldIds: [],
      fieldOrder: [],
      columnWidths: {},
      frozenFieldIds: [],
      searchMode: "results_only",
      fillRules: [],
      groupAggregations: {},
      expandedGroupKeys: [],
      showGroupRecordCount: true,
    });
  });

  it("rejects corrupted non-array layout data instead of silently hiding it", () => {
    const corrupted = {
      ...base,
      config: { ...base.config, hiddenFieldIds: "hidden" },
    } as unknown as Pick<GridViewDto, "config" | "filters" | "sorts" | "groups">;
    expect(() => cloneDefinition(corrupted)).toThrow(/hiddenFieldIds/);
  });

  it("rejects an array-shaped config as corrupted metadata", () => {
    const corrupted = {
      ...base,
      config: [],
    } as unknown as Pick<GridViewDto, "config" | "filters" | "sorts" | "groups">;
    expect(() => cloneDefinition(corrupted)).toThrow(/config must be an object/);
  });
});
