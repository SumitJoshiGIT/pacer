import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { createQueryWrapper } from "@/test-utils/react-query";

const { listOrgs, listProjects } = vi.hoisted(() => ({ listOrgs: vi.fn(), listProjects: vi.fn() }));
vi.mock("../../lib/orgs-api", async (importOriginal) => ({ ...(await importOriginal<object>()), listOrgs }));
vi.mock("../../lib/projects-api", async (importOriginal) => ({ ...(await importOriginal<object>()), listProjects }));

import DashboardPage from "./page";

const renderPage = () => render(<DashboardPage />, { wrapper: createQueryWrapper() });

describe("DashboardPage", () => {
  beforeEach(() => {
    listOrgs.mockReset();
    listProjects.mockReset();
  });

  it("shows the caller's real counts and projects", async () => {
    listOrgs.mockResolvedValue({ items: [], total: 2 });
    listProjects.mockResolvedValue({ items: [{ id: "p1", name: "Widgets" }], total: 1 });
    renderPage();
    expect(await screen.findByRole("link", { name: "Widgets" })).toHaveAttribute("href", "/dashboard/projects/p1");
    expect(screen.getByText("2")).toBeInTheDocument();
  });

  it("shows an error, not zeros, when loading fails", async () => {
    listOrgs.mockRejectedValue(new Error("500"));
    listProjects.mockRejectedValue(new Error("500"));
    renderPage();
    expect(await screen.findByText(/Couldn't load your overview/)).toBeInTheDocument();
  });
});
