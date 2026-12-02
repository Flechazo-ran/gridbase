import { describe, expect, it, vi } from "vitest";

import {
  DEFAULT_GRID_DENSITY,
  GRID_DENSITY_STORAGE_KEY,
  readGridDensity,
  writeGridDensity,
} from "./grid-density";

describe("grid density persistence", () => {
  it("uses default density for missing, malformed, or inaccessible storage", () => {
    expect(readGridDensity({ getItem: () => null })).toBe(DEFAULT_GRID_DENSITY);
    expect(readGridDensity({ getItem: () => "oversized" })).toBe(DEFAULT_GRID_DENSITY);
    expect(readGridDensity({ getItem: () => { throw new Error("denied"); } })).toBe(
      DEFAULT_GRID_DENSITY,
    );
  });

  it.each(["compact", "default", "comfortable"] as const)(
    "round-trips the %s density",
    (density) => {
      const setItem = vi.fn();
      writeGridDensity({ setItem }, density);
      expect(setItem).toHaveBeenCalledWith(GRID_DENSITY_STORAGE_KEY, density);
      expect(readGridDensity({ getItem: () => density })).toBe(density);
    },
  );
});
