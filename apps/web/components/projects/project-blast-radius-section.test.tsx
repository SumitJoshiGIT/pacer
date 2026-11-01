import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createQueryWrapper } from "@/test-utils/react-query";
import type { BlastRadius, FileTree } from "@/lib/graph-api";

const { getFileTree, getBlastRadius } = vi.hoisted(() => ({ getFileTree: vi.fn(), getBlastRadius: vi.fn() }));
vi.mock("@/lib/graph-api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/graph-api")>("@/lib/graph-api");
  return { ...actual, getFileTree, getBlastRadius };
});

import { ProjectBlastRadiusSection } from "./project-blast-radius-section";

const projectId = "p-1";
const file = (path: string) => ({ path, nodeType: "file", nodeHash: "h", metrics: null, discussionCount: 0 });
const tree: FileTree = { commitSha: "s", authorName: null, authorEmail: null, authoredAt: null, files: [file("src/core.ts"), file("src/api.ts"), file("src/web.ts")] };

function renderSection(defaultPath?: string) {
  return render(<ProjectBlastRadiusSection projectId={projectId} defaultPath={defaultPath} />, { wrapper: createQueryWrapper() });
}

describe("ProjectBlastRadiusSection", () => {
  beforeEach(() => {
    getFileTree.mockReset();
    getBlastRadius.mockReset();
  });

  it("shows an empty state when nothing is indexed yet", async () => {
    getFileTree.mockResolvedValue(null);
    renderSection();

    expect(await screen.findByText(/no files indexed yet/i)).toBeInTheDocument();
  });

  it("fetches nothing until a file is chosen", async () => {
    getFileTree.mockResolvedValue(tree);
    renderSection();

    await screen.findByLabelText("Blast radius file");
    expect(getBlastRadius).not.toHaveBeenCalled();
  });

  it("groups dependents by distance, nearest first, each linking into the Graph tab (FR-3.3 / FR-5.4)", async () => {
    getFileTree.mockResolvedValue(tree);
    const radius: BlastRadius = {
      path: "src/core.ts",
      dependencies: ["src/util.ts"],
      dependents: [
        { path: "src/api.ts", depth: 1, via: "src/core.ts" },
        { path: "src/web.ts", depth: 2, via: "src/api.ts" },
      ],
      truncated: false,
    };
    getBlastRadius.mockResolvedValue(radius);
    const user = userEvent.setup();
    renderSection();

    await user.selectOptions(await screen.findByLabelText("Blast radius file"), "src/core.ts");

    expect(await screen.findByText("2 dependents")).toBeInTheDocument();
    expect(getBlastRadius).toHaveBeenCalledWith(projectId, "src/core.ts");
    expect(screen.getByText("Imports it directly")).toBeInTheDocument();
    expect(screen.getByText("2 steps away")).toBeInTheDocument();
    expect(screen.getByText("via src/api.ts")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "src/web.ts" })).toHaveAttribute("href", "/dashboard/projects/p-1/graph?path=src%2Fweb.ts");
    expect(screen.getByRole("link", { name: "src/util.ts" })).toBeInTheDocument();
  });

  it("says a change stays local when nothing imports the file", async () => {
    getFileTree.mockResolvedValue(tree);
    getBlastRadius.mockResolvedValue({ path: "src/web.ts", dependencies: [], dependents: [], truncated: false });
    renderSection("src/web.ts");

    expect(await screen.findByText(/nothing imports this file/i)).toBeInTheDocument();
    expect(screen.getByText("0 dependents")).toBeInTheDocument();
  });
});
