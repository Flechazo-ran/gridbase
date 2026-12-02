import "@testing-library/jest-dom/vitest";

import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AdminRoute } from "./admin-route";

const replace = vi.fn();
let authUser: Record<string, unknown> | null;

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace }),
}));

vi.mock("../auth/auth-context", () => ({
  useAuth: () => ({ loading: false, user: authUser }),
}));

describe("AdminRoute", () => {
  beforeEach(() => {
    replace.mockReset();
    authUser = {
      id: "normal-user",
      username: "normal",
      displayName: "Normal User",
      isAdmin: false,
      mustChangePassword: false,
    };
  });

  it("shows an explicit 403 state to a normal user", () => {
    render(<AdminRoute>admin content</AdminRoute>);

    expect(screen.getByText("无管理员权限")).toBeInTheDocument();
    expect(screen.queryByText("admin content")).not.toBeInTheDocument();
  });

  it("redirects unauthenticated access to login", () => {
    authUser = null;
    render(<AdminRoute>admin content</AdminRoute>);

    expect(replace).toHaveBeenCalledWith("/login");
    expect(screen.queryByText("admin content")).not.toBeInTheDocument();
  });
});
