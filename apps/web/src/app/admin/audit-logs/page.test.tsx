import "@testing-library/jest-dom/vitest";

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import AuditLogsAdminPage from "./page";

const mocks = vi.hoisted(() => ({ list: vi.fn(), detail: vi.fn(), users: vi.fn(), tables: vi.fn(), replace: vi.fn() }));
vi.mock("next/link", () => ({ default: ({ children }: { children: React.ReactNode }) => <span>{children}</span> }));
vi.mock("next/navigation", () => ({ usePathname: () => "/admin/audit-logs", useRouter: () => ({ replace: mocks.replace }) }));
vi.mock("../../../auth/auth-context", () => ({ useAuth: () => ({ loading: false, logout: vi.fn(), user: { id: "admin", username: "admin", displayName: "管理员", isAdmin: true, mustChangePassword: false } }) }));
vi.mock("../../../services/api-client", () => ({ ApiClientError: class extends Error {}, auditApi: { list: mocks.list, detail: mocks.detail }, usersApi: { list: mocks.users }, tablesApi: { list: mocks.tables } }));

const row = { id: "1", action: "RESTORE", actor: { id: "admin", username: "admin", displayName: "管理员" }, resourceType: "record", resourceId: "record-1", tableId: "table-1", recordId: "record-1", summary: "RESOURCE_RESTORED", metadata: {}, createdAt: "2026-08-11T00:00:00.000Z" };

describe("AuditLogsAdminPage", () => {
  beforeEach(() => { mocks.list.mockReset().mockResolvedValue({ items: [row], total: 1, page: 1, pageSize: 50 }); mocks.detail.mockReset().mockResolvedValue({ ...row, before: { deleted: true }, after: { deleted: false }, ipAddress: null }); mocks.users.mockReset().mockResolvedValue([]); mocks.tables.mockReset().mockResolvedValue([]); });

  it("renders append-only logs and opens a safe JSON detail drawer", async () => {
    render(<AuditLogsAdminPage />);
    await screen.findByText("RESOURCE_RESTORED");
    fireEvent.click(screen.getByText("RESOURCE_RESTORED"));
    await waitFor(() => expect(mocks.detail).toHaveBeenCalledWith("1"));
    expect(await screen.findByText("Before")).toBeVisible();
    expect(screen.getByText(/"deleted": true/)).toBeVisible();
  });
});
