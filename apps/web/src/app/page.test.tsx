import "@testing-library/jest-dom/vitest";

import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import HomePage from "./page";

const mocks = vi.hoisted(() => ({
  replace: vi.fn(),
  listTables: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mocks.replace }),
}));

vi.mock("../services/api-client", () => ({
  tablesApi: { list: mocks.listTables },
}));

vi.mock("../auth/auth-context", () => ({
  useAuth: () => ({
    loading: false,
    logout: vi.fn(),
    user: {
      id: "grid-test-user",
      username: "grid_test",
      displayName: "Data grid Test User",
      isAdmin: true,
      mustChangePassword: false,
    },
  }),
}));

describe("HomePage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("redirects to the first accessible table", async () => {
    mocks.listTables.mockResolvedValue([{ id: "table-first" }]);
    render(<HomePage />);
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/tables/table-first"));
  });

  it("renders the administrator empty state when no table exists", async () => {
    mocks.listTables.mockResolvedValue([]);
    render(<HomePage />);
    expect(await screen.findByText("GridBase")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "GridBase Logo" })).toHaveAttribute(
      "src",
      expect.stringContaining("/brand/app-icon.png"),
    );
    expect(screen.getByText("Data grid Test User")).toBeInTheDocument();
    expect(screen.getByText("当前暂无数据表。")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /数据表管理/ })).toHaveAttribute(
      "href",
      "/admin/tables",
    );
  });
});
