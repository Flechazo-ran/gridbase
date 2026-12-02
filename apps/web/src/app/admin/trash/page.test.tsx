import "@testing-library/jest-dom/vitest";

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import TrashAdminPage from "./page";

const mocks = vi.hoisted(() => ({ list: vi.fn(), restore: vi.fn(), purge: vi.fn(), tables: vi.fn(), replace: vi.fn() }));
vi.mock("next/link", () => ({ default: ({ children }: { children: React.ReactNode }) => <span>{children}</span> }));
vi.mock("next/navigation", () => ({ usePathname: () => "/admin/trash", useRouter: () => ({ replace: mocks.replace }) }));
vi.mock("../../../auth/auth-context", () => ({ useAuth: () => ({ loading: false, logout: vi.fn(), user: { id: "admin", username: "admin", displayName: "管理员", isAdmin: true, mustChangePassword: false } }) }));
vi.mock("../../../services/api-client", () => ({
  ApiClientError: class extends Error {},
  tablesApi: { list: mocks.tables },
  trashApi: { list: mocks.list, restore: mocks.restore, purge: mocks.purge },
}));

const item = { resourceType: "record", id: "record-1", name: "已删除记录", tableId: "table-1", tableName: "测试表", deletedAt: "2026-08-11T00:00:00.000Z", restorable: true, purgeable: true, blockedReason: null };

describe("TrashAdminPage", () => {
  beforeEach(() => { mocks.list.mockReset().mockResolvedValue({ items: [item], total: 1, page: 1, pageSize: 50 }); mocks.tables.mockReset().mockResolvedValue([]); mocks.restore.mockReset().mockResolvedValue({}); mocks.purge.mockReset().mockResolvedValue(undefined); });

  it("renders Trash rows and restores through the admin API", async () => {
    render(<TrashAdminPage />);
    await screen.findByText("已删除记录");
    fireEvent.click(screen.getByRole("button", { name: "恢复 已删除记录" }));
    const dialog = await screen.findByRole("dialog", { name: "恢复记录" });
    fireEvent.click(within(dialog).getByRole("button", { name: /恢\s*复/ }));
    await waitFor(() => expect(mocks.restore).toHaveBeenCalledWith("record", "record-1", undefined));
  });

  it("requires the irreversible confirmation text before purge", async () => {
    render(<TrashAdminPage />); await screen.findByText("已删除记录");
    fireEvent.click(screen.getByRole("button", { name: "永久删除 已删除记录" }));
    const dialog = await screen.findByRole("dialog", { name: "永久删除资源" });
    const action = within(dialog).getByRole("button", { name: "永久删除" });
    expect(action).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText("永久删除确认文本"), { target: { value: "PERMANENT_DELETE" } });
    expect(action).toBeEnabled(); fireEvent.click(action);
    await waitFor(() => expect(mocks.purge).toHaveBeenCalledWith("record", "record-1"));
  });
});
