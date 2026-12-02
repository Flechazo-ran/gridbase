import { describe, expect, it, vi } from "vitest";

import {
  DEFAULT_WORKSPACE_SIDEBAR_STATE,
  WORKSPACE_SIDEBAR_MAX_WIDTH,
  WORKSPACE_SIDEBAR_MIN_WIDTH,
  WORKSPACE_SIDEBAR_STATE_KEY,
  WORKSPACE_SIDEBAR_WIDTH_KEY,
  clampWorkspaceSidebarWidth,
  readWorkspaceSidebarState,
  parseWorkspaceSidebarSnapshot,
  workspaceSidebarSnapshot,
  writeWorkspaceSidebarCollapsed,
  writeWorkspaceSidebarWidth,
} from "./workspace-sidebar-state";

describe("workspace sidebar state", () => {
  it("uses the expanded 260px default when storage is empty", () => {
    expect(readWorkspaceSidebarState({ getItem: () => null })).toEqual(DEFAULT_WORKSPACE_SIDEBAR_STATE);
  });

  it("restores a persisted collapsed state and valid width", () => {
    const values = new Map([
      [WORKSPACE_SIDEBAR_STATE_KEY, "collapsed"],
      [WORKSPACE_SIDEBAR_WIDTH_KEY, "336"],
    ]);
    expect(readWorkspaceSidebarState({ getItem: (key) => values.get(key) ?? null })).toEqual({
      collapsed: true,
      width: 336,
    });
  });

  it("falls back safely for malformed or out-of-range widths", () => {
    for (const value of ["not-a-number", "199", "421", "Infinity"]) {
      expect(readWorkspaceSidebarState({
        getItem: (key) => key === WORKSPACE_SIDEBAR_WIDTH_KEY ? value : null,
      }).width).toBe(DEFAULT_WORKSPACE_SIDEBAR_STATE.width);
    }
  });

  it("falls back safely when storage access throws", () => {
    expect(readWorkspaceSidebarState({ getItem: () => { throw new Error("denied"); } }))
      .toEqual(DEFAULT_WORKSPACE_SIDEBAR_STATE);
  });

  it("clamps drag widths to the supported range", () => {
    expect(clampWorkspaceSidebarWidth(120)).toBe(WORKSPACE_SIDEBAR_MIN_WIDTH);
    expect(clampWorkspaceSidebarWidth(335.6)).toBe(336);
    expect(clampWorkspaceSidebarWidth(600)).toBe(WORKSPACE_SIDEBAR_MAX_WIDTH);
  });

  it("persists collapsed and width values using explicit keys", () => {
    const setItem = vi.fn();
    writeWorkspaceSidebarCollapsed({ setItem }, true);
    writeWorkspaceSidebarWidth({ setItem }, 350);
    expect(setItem).toHaveBeenNthCalledWith(1, WORKSPACE_SIDEBAR_STATE_KEY, "collapsed");
    expect(setItem).toHaveBeenNthCalledWith(2, WORKSPACE_SIDEBAR_WIDTH_KEY, "350");
  });

  it("serializes a stable hydration snapshot", () => {
    expect(workspaceSidebarSnapshot({ collapsed: true, width: 312 })).toBe("collapsed:312");
    expect(parseWorkspaceSidebarSnapshot("collapsed:312")).toEqual({ collapsed: true, width: 312 });
    expect(parseWorkspaceSidebarSnapshot("expanded:invalid")).toEqual(DEFAULT_WORKSPACE_SIDEBAR_STATE);
  });
});
