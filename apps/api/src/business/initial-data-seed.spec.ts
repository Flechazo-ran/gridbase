import { INITIAL_DATA_SOURCE } from "./initial-data-seed";

describe("initial data source marker", () => {
  it("fits the participant list source_type VARCHAR(20) contract", () => {
    expect(INITIAL_DATA_SOURCE).toBe("INITIAL_20260825");
    expect(INITIAL_DATA_SOURCE.length).toBeLessThanOrEqual(20);
  });
});
