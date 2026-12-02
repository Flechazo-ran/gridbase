import "@testing-library/jest-dom/vitest";

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import PermissionsAdminPage from "./page";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  replacePermissions: vi.fn(),
  list: vi.fn(),
}));

const normalUser = {
  id: "user-1",
  username: "normal",
  displayName: "普通用户",
  isAdmin: false,
  status: "active",
  mustChangePassword: false,
  lastLoginAt: null,
  createdAt: "2026-08-07T00:00:00.000Z",
  updatedAt: "2026-08-07T00:00:00.000Z",
};

vi.mock("next/link", () => ({
  default: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/admin/permissions",
  useRouter: () => ({ replace: vi.fn() }),
}));

vi.mock("../../../auth/auth-context", () => ({
  useAuth: () => ({
    loading: false,
    logout: vi.fn(),
    user: {
      id: "admin-1",
      username: "admin",
      displayName: "管理员",
      isAdmin: true,
      mustChangePassword: false,
    },
  }),
}));

vi.mock("../../../services/api-client", () => ({
  ApiClientError: class extends Error {},
  usersApi: { list: mocks.list },
  permissionsApi: { get: mocks.get, replace: mocks.replacePermissions },
}));

async function chooseUser(label: string): Promise<void> {
  fireEvent.mouseDown(screen.getByRole("combobox"));
  const option = await screen.findByText(label);
  fireEvent.click(option);
}

describe("PermissionsAdminPage", () => {
  beforeEach(() => {
    mocks.list.mockReset().mockResolvedValue([normalUser]);
    mocks.get.mockReset();
    mocks.replacePermissions.mockReset();
  });

  it("renders only granted levels and represents no access by removing the grant", async () => {
    mocks.get.mockResolvedValue({
      user: normalUser,
      implicitAdmin: false,
      permissions: [
        { tableId: "table-a", tableName: "数据表 A", permission: null },
      ],
    });
    render(<PermissionsAdminPage />);
    await waitFor(() => expect(mocks.list).toHaveBeenCalled());
    await chooseUser("普通用户 (normal)");

    await screen.findByText("数据表 A");
    const permission = screen.getByRole("combobox", { name: "数据表 A 权限" });
    expect(permission).toBeInTheDocument();
    fireEvent.mouseDown(permission);
    for (const label of ["查看", "编辑", "管理"]) expect(await screen.findByText(label, { selector: ".ant-select-item-option-content" })).toBeInTheDocument();
    expect(screen.queryByText("无权限", { selector: ".ant-select-item-option-content" })).not.toBeInTheDocument();
  });

  it("shows the no-table empty state", async () => {
    mocks.get.mockResolvedValue({ user: normalUser, implicitAdmin: false, permissions: [] });
    render(<PermissionsAdminPage />);
    await waitFor(() => expect(mocks.list).toHaveBeenCalled());
    await chooseUser("普通用户 (normal)");

    expect(
      await screen.findByText("当前暂无数据表，请在后续数据表管理功能中创建。"),
    ).toBeVisible();
  });

  it("shows implicit permissions instead of a matrix for an administrator", async () => {
    const admin = { ...normalUser, id: "admin-2", isAdmin: true, displayName: "另一管理员" };
    mocks.list.mockResolvedValue([admin]);
    mocks.get.mockResolvedValue({ user: admin, implicitAdmin: true, permissions: [] });
    render(<PermissionsAdminPage />);
    await waitFor(() => expect(mocks.list).toHaveBeenCalled());
    await chooseUser("另一管理员 (normal) · 系统管理员");

    expect(
      await screen.findByText("系统管理员默认拥有所有数据表权限，无需单独分配。"),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: /保存权限/ })).toBeDisabled();
  });
});
