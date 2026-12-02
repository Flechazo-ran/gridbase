import type { GridDensity } from "./types";

export const GRID_DENSITY_STORAGE_KEY = "workspace-grid-density";
export const GRID_DENSITY_CHANGE_EVENT = "workspace-grid-density-change";
export const DEFAULT_GRID_DENSITY: GridDensity = "default";

export const GRID_DENSITY_ROW_HEIGHTS: Record<GridDensity, number> = {
  compact: 32,
  default: 38,
  comfortable: 46,
};

export const GRID_DENSITY_GROUP_HEIGHTS: Record<GridDensity, number> = {
  compact: 28,
  default: 32,
  comfortable: 36,
};

export function isGridDensity(value: string | null): value is GridDensity {
  return value === "compact" || value === "default" || value === "comfortable";
}

export function readGridDensity(storage: Pick<Storage, "getItem">): GridDensity {
  try {
    const value = storage.getItem(GRID_DENSITY_STORAGE_KEY);
    return isGridDensity(value) ? value : DEFAULT_GRID_DENSITY;
  } catch {
    return DEFAULT_GRID_DENSITY;
  }
}

export function writeGridDensity(
  storage: Pick<Storage, "setItem">,
  density: GridDensity,
): void {
  try {
    storage.setItem(GRID_DENSITY_STORAGE_KEY, density);
  } catch {
    // Persistence failure is non-fatal in restricted browser contexts.
  }
}
