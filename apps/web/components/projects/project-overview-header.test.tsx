import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { createQueryWrapper } from "@/test-utils/react-query";
import type { Org } from "@/lib/orgs-api";
import type { Project } from "@/lib/projects-api";

const { getProject } = vi.hoisted(() => ({ getProject: vi.fn() }));
vi.mock("@/lib/projects-api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/projects-api")>("@/lib/projects-api");
  return { ...actual, getProject };
});

const { useOrgsPicker } = vi.hoisted(() => ({ useOrgsPicker: vi.fn() }));
vi.mock("@/lib/use-orgs-picker", () => ({ useOrgsPicker }));

import { ProjectOverviewHeader } from "./project-overview-header";

const org: Org = { id: "org-1", name: "Acme", slug: "acme" };
const project: Project = { id: "p-1", orgId: "org-1", name: "API", status: "active", description: "The core API." };

function renderHeader() {
  return render(<ProjectOverviewHeader projectId="p-1" />, { wrapper: createQueryWrapper() });
}

describe("ProjectOverviewHeader", () => {
  beforeEach(() => {
    getProject.mockReset();
    useOrgsPicker.mockReturnValue({ data: { items: [org], page: 1, limit: 100, total: 1 } });
  });

  it("renders the project name, status, org, and description", async () => {
    getProject.mockResolvedValue(project);
    renderHeader();

    expect(await screen.findByText("API")).toBeInTheDocument();
    expect(screen.getByText("Active")).toBeInTheDocument();
    expect(screen.getByText("Acme")).toBeInTheDocument();
    expect(screen.getByText("The core API.")).toBeInTheDocument();
  });

  it("shows a not-found message when the project doesn't resolve", async () => {
    getProject.mockRejectedValue(new Error("404"));
    renderHeader();

    expect(await screen.findByText(/something went wrong|project not found/i)).toBeInTheDocument();
  });
});
