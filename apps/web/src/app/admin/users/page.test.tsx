import "@testing-library/jest-dom/vitest";

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import UsersAdminPage from "./page";

const mocks = vi.hoisted(() => ({
  replace: vi.fn(),
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  resetPassword: vi.fn(),
  getPermissions: vi.fn(),
  replacePermissions: vi.fn(),
}));

const users = [
  {
    id: "admin-1",
    username: "admin",
    displayName: "系统管理员",
    isAdmin: true,
    status: "active",
    mustChangePassword: false,
    lastLoginAt: null,
    createdAt: "2026-08-07T00:00:00.000Z",
    updatedAt: "2026-08-07T00:00:00.000Z",
  },
  {
    id: "user-1",
    username: "zhangsan",
    displayName: "张三",
    isAdmin: false,
    status: "active",
    mustChangePassword: true,
    lastLoginAt: null,
    createdAt: "2026-08-07T00:00:00.000Z",
    updatedAt: "2026-08-07T00:00:00.000Z",
  },
];

vi.mock("next/link", () => ({
  default: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/admin/users",
  useRouter: () => ({ replace: mocks.replace }),
}));

vi.mock("../../../auth/auth-context", () => ({
  useAuth: () => ({
    loading: false,
    logout: vi.fn(),
    user: {
      id: "admin-1",
      username: "admin",
      displayName: "系统管理员",
      isAdmin: true,
      mustChangePassword: false,
    },
  }),
}));

vi.mock("../../../services/api-client", () => ({
  ApiClientError: class extends Error {},
  usersApi: {
    list: mocks.list,
    create: mocks.create,
    update: mocks.update,
    remove: mocks.remove,
    resetPassword: mocks.resetPassword,
  },
  permissionsApi: {
    get: mocks.getPermissions,
    replace: mocks.replacePermissions,
  },
}));

describe("UsersAdminPage", () => {
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.list.mockReset().mockResolvedValue(users);
    mocks.create.mockReset().mockResolvedValue(users[1]);
    mocks.update.mockReset().mockResolvedValue(users[1]);
    mocks.remove.mockReset().mockResolvedValue(undefined);
    mocks.resetPassword.mockReset().mockResolvedValue(users[1]);
    mocks.getPermissions.mockReset().mockImplementation((userId: string) => Promise.resolve(
      userId === "admin-1"
        ? { user: users[0], implicitAdmin: true, permissions: [] }
        : {
            user: users[1],
            implicitAdmin: false,
            permissions: [
              { tableId: "contracts", tableName: "客户合同信息总表", permission: "view" },
              { tableId: "standards", tableName: "标准库", permission: "edit" },
              { tableId: "units", tableName: "单位信息库", permission: "view" },
              { tableId: "participant-imports", tableName: "参编名单导入表", permission: "edit" },
            ],
          },
    ));
    mocks.replacePermissions.mockReset().mockResolvedValue({
      user: users[1],
    implicitAdmin: false,
    permissions: [
        { tableId: "contracts", tableName: "客户合同信息总表", permission: "manage" },
        { tableId: "standards", tableName: "标准库", permission: "edit" },
        { tableId: "units", tableName: "单位信息库", permission: "view" },
        { tableId: "participant-imports", tableName: "参编名单导入表", permission: "edit" },
      ],
    });
  });

  it("renders users and disables self-disable and self-reset", async () => {
    render(<UsersAdminPage />);

    await screen.findByText("张三");
    expect(screen.getByText("zhangsan")).toBeInTheDocument();
    expect(screen.getAllByText("系统管理员").length).toBeGreaterThan(1);
    expect(screen.getAllByText("查看").length).toBeGreaterThan(0);
    expect(screen.getAllByText("编辑").length).toBeGreaterThan(0);
    const selfRow = screen.getByText("当前账号").closest("tr");
    expect(selfRow).not.toBeNull();
    expect(within(selfRow!).getByRole("button", { name: /禁用/ })).toBeDisabled();
    expect(
      within(selfRow!).getByRole("button", { name: "重置 系统管理员 密码" }),
    ).toBeDisabled();
    expect(within(selfRow!).getByRole("button", { name: "删除 系统管理员" })).toBeDisabled();
    const memberRow = screen.getByText("张三").closest("tr");
    expect(within(memberRow!).getByRole("button", { name: "删除 张三" })).toBeEnabled();
    expect(consoleError.mock.calls.flat().join(" ")).not.toContain(
      "Instance created by `useForm` is not connected",
    );
  });

  it("deletes a normal member after destructive confirmation and refreshes the list", async () => {
    render(<UsersAdminPage />);
    await screen.findByText("张三");

    fireEvent.click(screen.getByRole("button", { name: "删除 张三" }));
    const dialog = await screen.findByRole("dialog", { name: "删除用户" });
    expect(within(dialog).getByText(/历史操作记录仍会保留/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "确认删除" }));

    await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith("user-1"));
    await waitFor(() => expect(mocks.list.mock.invocationCallOrder.some(
      (order) => order > mocks.remove.mock.invocationCallOrder[0]!,
    )).toBe(true));
  });

  it("edits core fact-source and participant-import permissions through the existing replacement API", async () => {
    render(<UsersAdminPage />);
    await screen.findByText("张三");

    fireEvent.click(screen.getByRole("button", { name: "设置 张三 权限" }));
    const dialog = await screen.findByRole("dialog", { name: "设置权限：张三" });
    fireEvent.mouseDown(within(dialog).getByRole("combobox", { name: "客户合同信息总表权限" }));
    fireEvent.click(await screen.findByText("管理", { selector: ".ant-select-item-option-content" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "保存权限" }));

    await waitFor(() => expect(mocks.replacePermissions).toHaveBeenCalledWith(
      "user-1",
      [
        { tableId: "contracts", permission: "manage" },
        { tableId: "standards", permission: "edit" },
        { tableId: "units", permission: "view" },
        { tableId: "participant-imports", permission: "edit" },
      ],
    ));
  });

  it("shows the generated default-password rule without temporary-password inputs", async () => {
    render(<UsersAdminPage />);
    await screen.findByText("张三");

    fireEvent.click(screen.getByRole("button", { name: /新增用户/ }));
    const dialog = await screen.findByRole("dialog", { name: "新增用户" });
    expect(within(dialog).getByText(/登录账号@itest/)).toBeInTheDocument();
    expect(within(dialog).getByText(/首次登录不强制改密/)).toBeInTheDocument();
    expect(screen.queryByLabelText("临时密码")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("确认临时密码")).not.toBeInTheDocument();
  });

  it("submits a new user and lets the server generate the default password", async () => {
    render(<UsersAdminPage />);
    await screen.findByText("张三");
    fireEvent.click(screen.getByRole("button", { name: /新增用户/ }));
    fireEvent.change(screen.getByLabelText("用户名"), { target: { value: "lisi" } });
    fireEvent.change(screen.getByLabelText("姓名/显示名称"), { target: { value: "李四" } });
    fireEvent.click(screen.getByRole("button", { name: "创建用户" }));

    await waitFor(() =>
      expect(mocks.create).toHaveBeenCalledWith({
        username: "lisi",
        displayName: "李四",
      }),
    );
  });
});
