export const WORKSPACE_SIDEBAR_STATE_KEY = "workspace-sidebar-state";
export const WORKSPACE_SIDEBAR_WIDTH_KEY = "workspace-sidebar-width";
export const WORKSPACE_SIDEBAR_CHANGE_EVENT = "workspace-sidebar-change";

export const WORKSPACE_SIDEBAR_DEFAULT_WIDTH = 260;
export const WORKSPACE_SIDEBAR_MIN_WIDTH = 200;
export const WORKSPACE_SIDEBAR_MAX_WIDTH = 420;

export interface WorkspaceSidebarState {
  collapsed: boolean;
  width: number;
}

export const DEFAULT_WORKSPACE_SIDEBAR_STATE: WorkspaceSidebarState = {
  collapsed: false,
  width: WORKSPACE_SIDEBAR_DEFAULT_WIDTH,
};

export function clampWorkspaceSidebarWidth(width: number): number {
  return Math.min(
    WORKSPACE_SIDEBAR_MAX_WIDTH,
    Math.max(WORKSPACE_SIDEBAR_MIN_WIDTH, Math.round(width)),
  );
}

export function readWorkspaceSidebarState(storage: Pick<Storage, "getItem">): WorkspaceSidebarState {
  try {
    const collapsedValue = storage.getItem(WORKSPACE_SIDEBAR_STATE_KEY);
    const widthValue = storage.getItem(WORKSPACE_SIDEBAR_WIDTH_KEY);
    const width = widthValue === null ? WORKSPACE_SIDEBAR_DEFAULT_WIDTH : Number(widthValue);

    return {
      collapsed: collapsedValue === "collapsed",
      width: Number.isFinite(width)
        && width >= WORKSPACE_SIDEBAR_MIN_WIDTH
        && width <= WORKSPACE_SIDEBAR_MAX_WIDTH
        ? Math.round(width)
        : WORKSPACE_SIDEBAR_DEFAULT_WIDTH,
    };
  } catch {
    return DEFAULT_WORKSPACE_SIDEBAR_STATE;
  }
}

export function workspaceSidebarSnapshot(state: WorkspaceSidebarState): string {
  return `${state.collapsed ? "collapsed" : "expanded"}:${state.width}`;
}

export function parseWorkspaceSidebarSnapshot(snapshot: string): WorkspaceSidebarState {
  const [collapsed, widthValue] = snapshot.split(":");
  const width = Number(widthValue);
  return {
    collapsed: collapsed === "collapsed",
    width: Number.isFinite(width) ? clampWorkspaceSidebarWidth(width) : WORKSPACE_SIDEBAR_DEFAULT_WIDTH,
  };
}

export function writeWorkspaceSidebarCollapsed(
  storage: Pick<Storage, "setItem">,
  collapsed: boolean,
): void {
  try {
    storage.setItem(WORKSPACE_SIDEBAR_STATE_KEY, collapsed ? "collapsed" : "expanded");
  } catch {
    // Persistence failure is non-fatal in restricted browser contexts.
  }
}

export function writeWorkspaceSidebarWidth(storage: Pick<Storage, "setItem">, width: number): void {
  try {
    storage.setItem(WORKSPACE_SIDEBAR_WIDTH_KEY, String(clampWorkspaceSidebarWidth(width)));
  } catch {
    // Persistence failure is non-fatal in restricted browser contexts.
  }
}
