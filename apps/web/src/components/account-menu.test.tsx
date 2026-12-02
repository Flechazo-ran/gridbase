import "@testing-library/jest-dom/vitest";

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AccountMenu } from "./account-menu";

const mocks = vi.hoisted(() => ({
  changePassword: vi.fn(),
  logout: vi.fn(),
  replace: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: mocks.replace }) }));
vi.mock("../auth/auth-context", () => ({
  useAuth: () => ({
    changePassword: mocks.changePassword,
    logout: mocks.logout,
    user: {
      id: "admin-id",
      username: "admin",
      displayName: "系统管理员",
      isAdmin: true,
      mustChangePassword: false,
    },
  }),
}));
vi.mock("../services/api-client", () => ({
  ApiClientError: class extends Error {
    constructor(public status: number, public code: string, message: string) {
      super(message);
    }
  },
}));

async function openPasswordDialog() {
  fireEvent.click(screen.getByRole("button", { name: "当前账户：系统管理员" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: /修改密码/ }));
  return screen.findByRole("dialog", { name: "修改密码" });
}

describe("AccountMenu", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.changePassword.mockResolvedValue({});
    mocks.logout.mockResolvedValue(undefined);
  });

  it("opens from the whole current-user control and exposes change password and logout", async () => {
    render(<AccountMenu />);
    const trigger = screen.getByRole("button", { name: "当前账户：系统管理员" });
    expect(trigger).toHaveTextContent("系统管理员");
    expect(trigger).toHaveTextContent("管理员");
    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.click(trigger);
    expect(await screen.findByRole("menuitem", { name: /修改密码/ })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /退出登录/ })).toBeInTheDocument();
  });

  it("rejects mismatched new passwords before calling the API", async () => {
    render(<AccountMenu />);
    const dialog = await openPasswordDialog();
    fireEvent.change(within(dialog).getByLabelText("当前密码"), { target: { value: "Current-Password" } });
    fireEvent.change(within(dialog).getByLabelText("新密码"), { target: { value: "New-Password-1" } });
    fireEvent.change(within(dialog).getByLabelText("确认新密码"), { target: { value: "New-Password-2" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "保存新密码" }));
    expect(await within(dialog).findByText("两次输入的新密码不一致")).toBeInTheDocument();
    expect(mocks.changePassword).not.toHaveBeenCalled();
  });

  it("sends the current password to the protected API and displays its rejection", async () => {
    const { ApiClientError } = await import("../services/api-client");
    mocks.changePassword.mockRejectedValueOnce(
      new ApiClientError(400, "INVALID_CURRENT_PASSWORD", "当前密码不正确", {}),
    );
    render(<AccountMenu />);
    const dialog = await openPasswordDialog();
    fireEvent.change(within(dialog).getByLabelText("当前密码"), { target: { value: "Wrong-Current" } });
    fireEvent.change(within(dialog).getByLabelText("新密码"), { target: { value: "New-Password-1" } });
    fireEvent.change(within(dialog).getByLabelText("确认新密码"), { target: { value: "New-Password-1" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "保存新密码" }));
    expect(await within(dialog).findByText("当前密码不正确")).toBeInTheDocument();
    expect(mocks.changePassword).toHaveBeenCalledWith("Wrong-Current", "New-Password-1");
  });

  it("uses the existing logout action and returns to login", async () => {
    render(<AccountMenu />);
    fireEvent.click(screen.getByRole("button", { name: "当前账户：系统管理员" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /退出登录/ }));
    await waitFor(() => expect(mocks.logout).toHaveBeenCalledOnce());
    expect(mocks.replace).toHaveBeenCalledWith("/login");
  });
});
