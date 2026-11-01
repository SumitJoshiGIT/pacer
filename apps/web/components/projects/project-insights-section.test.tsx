import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createQueryWrapper } from "@/test-utils/react-query";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const mocks = vi.hoisted(() => ({
  getOwnership: vi.fn(),
  getImpact: vi.fn(),
  getDebtHeatmap: vi.fn(),
  getFileTree: vi.fn(),
  getBlastRadius: vi.fn(),
  listProjectTasks: vi.fn(),
  getEvents: vi.fn(),
  getRepository: vi.fn(),
}));
vi.mock("@/lib/graph-api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/graph-api")>("@/lib/graph-api");
  const { getOwnership, getImpact, getDebtHeatmap, getFileTree, getBlastRadius } = mocks;
  return { ...actual, getOwnership, getImpact, getDebtHeatmap, getFileTree, getBlastRadius };
});
vi.mock("@/lib/tasks-api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/tasks-api")>("@/lib/tasks-api");
  return { ...actual, listProjectTasks: mocks.listProjectTasks };
});
vi.mock("@/lib/github-api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/github-api")>("@/lib/github-api");
  return { ...actual, getEvents: mocks.getEvents, getRepository: mocks.getRepository };
});

const repository = { id: "r-1", projectId: "p-1", githubRepoId: "1", fullName: "a/b", installationId: "1", state: "indexed" as const };

import { eventsPerDay, ProjectInsightsSection } from "./project-insights-section";

const projectId = "p-1";
const ada = { authorName: "Ada", authorEmail: "ada@example.com" };
const grace = { authorName: "Grace", authorEmail: "grace@example.com" };

function renderSection() {
  return render(<ProjectInsightsSection projectId={projectId} />, { wrapper: createQueryWrapper() });
}

function primeEmpty() {
  mocks.getOwnership.mockResolvedValue(null);
  mocks.getImpact.mockResolvedValue(null);
  mocks.getDebtHeatmap.mockResolvedValue(null);
  mocks.getFileTree.mockResolvedValue(null);
  mocks.listProjectTasks.mockResolvedValue([]);
  mocks.getEvents.mockResolvedValue([]);
  mocks.getRepository.mockResolvedValue(repository);
}

describe("eventsPerDay", () => {
  it("buckets deliveries per UTC day, oldest first, dropping anything outside the window", () => {
    const now = new Date("2026-11-01T12:00:00.000Z");
    const counts = eventsPerDay(
      [{ receivedAt: "2026-11-01T01:00:00.000Z" }, { receivedAt: "2026-11-01T23:00:00.000Z" }, { receivedAt: "2026-10-31T00:00:00.000Z" }, { receivedAt: "2026-09-01T00:00:00.000Z" }],
      now,
      3,
    );
    expect(counts).toEqual([0, 1, 2]);
  });
});

describe("ProjectInsightsSection", () => {
  beforeEach(() => {
    for (const fn of Object.values(mocks)) fn.mockReset();
  });

  it("renders four KPI cards with empty-state copy, then every section's empty state", async () => {
    primeEmpty();
    renderSection();

    await screen.findByText("Knowledge islands");
    const metrics = screen.getByRole("region", { name: "Key metrics" });
    expect(within(metrics).getByText("Bus factor")).toBeInTheDocument();
    expect(within(metrics).getByText("Open tasks")).toBeInTheDocument();
    expect(within(metrics).getByText("GitHub events")).toBeInTheDocument();
    expect(within(metrics).getByText("No commits ingested yet")).toBeInTheDocument();
    expect(within(metrics).getByText("No history")).toBeInTheDocument();
    expect(await screen.findByText(/no files indexed yet/i)).toBeInTheDocument();
    expect(screen.getByText(/no github events recorded yet/i)).toBeInTheDocument();
  });

  it("asks for a repository instead of showing four failed graph sections when none is connected", async () => {
    primeEmpty();
    mocks.getRepository.mockResolvedValue(null);
    renderSection();

    expect(await screen.findByText(/connect a github repository on the dashboard tab/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to Dashboard" })).toHaveAttribute("href", "/dashboard/projects/p-1");
    expect(screen.getByText("Connect a repository first")).toBeInTheDocument();
    expect(screen.queryByText(/no files indexed yet/i)).not.toBeInTheDocument();
    expect(mocks.getOwnership).not.toHaveBeenCalled();
    expect(screen.getByText(/no github events recorded yet/i)).toBeInTheDocument();
  });

  it("derives the headline numbers from ownership, tasks and events", async () => {
    primeEmpty();
    mocks.getOwnership.mockResolvedValue({
      knowledgeIslandCount: 1,
      files: [
        { path: "src/a.ts", owners: [{ ...ada, share: 1 }], isKnowledgeIsland: true },
        { path: "src/b.ts", owners: [{ ...ada, share: 0.5 }, { ...grace, share: 0.5 }], isKnowledgeIsland: false },
      ],
      directories: [],
      project: { path: ".", fileCount: 2, knowledgeIslandCount: 1, busFactor: 1, owners: [] },
    });
    mocks.listProjectTasks.mockResolvedValue([
      { id: "1", projectId, title: "a", status: "todo" },
      { id: "2", projectId, title: "b", status: "in_progress" },
      { id: "3", projectId, title: "c", status: "done" },
    ]);
    mocks.getEvents.mockResolvedValue([{ id: "e1", eventType: "push", deliveryId: "d1", receivedAt: new Date().toISOString() }]);
    renderSection();

    await screen.findByText("Knowledge islands");
    const metrics = screen.getByRole("region", { name: "Key metrics" });
    expect(within(metrics).getByText("of 2 files with history have one owner")).toBeInTheDocument();
    expect(within(metrics).getByText("Bus-factor risk")).toBeInTheDocument();
    expect(within(metrics).getByText("Fragile")).toBeInTheDocument();
    expect(within(metrics).getByText("1 done of 3")).toBeInTheDocument();
    expect(within(metrics).getByText("1 in the last 14 days")).toBeInTheDocument();
  });

  it("an impact entry's 'Show files' filters the ownership list to that author on the same page (FR-5.4)", async () => {
    primeEmpty();
    mocks.getOwnership.mockResolvedValue({
      knowledgeIslandCount: 0,
      files: [
        { path: "src/ada.ts", owners: [{ ...ada, share: 1 }], isKnowledgeIsland: true },
        { path: "src/grace.ts", owners: [{ ...grace, share: 1 }], isKnowledgeIsland: true },
      ],
      directories: [],
      project: { path: ".", fileCount: 2, knowledgeIslandCount: 2, busFactor: 1, owners: [] },
    });
    mocks.getImpact.mockResolvedValue({
      window: "all",
      since: null,
      entries: [{ ...grace, pathPrefix: "src", score: 3, components: { churnAdjustedDiffSize: 3, hotspotProximity: 0, reviewEngagement: null } }],
    });
    Element.prototype.scrollIntoView = vi.fn();
    const user = userEvent.setup();
    renderSection();

    expect(await screen.findByText("src/ada.ts")).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "Show files" }));

    expect(screen.getByText("src/grace.ts")).toBeInTheDocument();
    expect(screen.queryByText("src/ada.ts")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Filter by author")).toHaveValue("grace@example.com");
  });
});
