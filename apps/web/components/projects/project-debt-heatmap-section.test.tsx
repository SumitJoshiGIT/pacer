import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { createQueryWrapper } from "@/test-utils/react-query";
import type { DebtHeatmap } from "@/lib/graph-api";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const { getDebtHeatmap } = vi.hoisted(() => ({ getDebtHeatmap: vi.fn() }));
vi.mock("@/lib/graph-api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/graph-api")>("@/lib/graph-api");
  return { ...actual, getDebtHeatmap };
});

import { ProjectDebtHeatmapSection } from "./project-debt-heatmap-section";

const projectId = "p-1";

function renderSection() {
  return render(<ProjectDebtHeatmapSection projectId={projectId} />, { wrapper: createQueryWrapper() });
}

describe("ProjectDebtHeatmapSection", () => {
  beforeEach(() => {
    getDebtHeatmap.mockReset();
  });

  it("shows an empty state when no commits have been ingested yet", async () => {
    getDebtHeatmap.mockResolvedValue(null);
    renderSection();

    expect(await screen.findByText(/no commits ingested yet/i)).toBeInTheDocument();
  });

  it("lists the hottest files, churn plus discussions, each linking into the Graph tab", async () => {
    const heatmap: DebtHeatmap = {
      files: [
        { path: "src/quiet.ts", churn: 5, changes: 1, authorCount: 1, lastChangedAt: null, discussionCount: 0 },
        { path: "src/hot.ts", churn: 400, changes: 12, authorCount: 3, lastChangedAt: "2026-10-01T00:00:00.000Z", discussionCount: 4 },
      ],
    };
    getDebtHeatmap.mockResolvedValue(heatmap);
    const { container } = renderSection();

    const rows = await screen.findAllByRole("row");
    expect(rows[1]).toHaveTextContent("src/hot.ts");
    expect(rows[1]).toHaveTextContent("400");
    expect(rows[1]).toHaveTextContent("12");
    expect(rows[1]).toHaveTextContent("4");
    expect(rows[2]).toHaveTextContent("src/quiet.ts");
    expect(screen.getByRole("link", { name: "src/hot.ts" })).toHaveAttribute("href", "/dashboard/projects/p-1/graph?path=src%2Fhot.ts");
    expect(container.querySelector(".recharts-responsive-container")).not.toBeNull();
    expect(screen.queryByText(/no review threads have been anchored yet/i)).not.toBeInTheDocument();
  });

  it("says so when no file has a review thread yet, instead of showing a silent flat axis", async () => {
    getDebtHeatmap.mockResolvedValue({ files: [{ path: "a.ts", churn: 1, changes: 1, authorCount: 1, lastChangedAt: null, discussionCount: 0 }] });
    renderSection();

    expect(await screen.findByText(/no review threads have been anchored yet/i)).toBeInTheDocument();
  });
});
