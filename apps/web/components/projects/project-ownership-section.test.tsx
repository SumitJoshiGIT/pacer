import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createQueryWrapper } from "@/test-utils/react-query";
import type { Ownership } from "@/lib/graph-api";

const { getOwnership } = vi.hoisted(() => ({
  getOwnership: vi.fn(),
}));
vi.mock("@/lib/graph-api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/graph-api")>("@/lib/graph-api");
  return { ...actual, getOwnership };
});

import { ProjectOwnershipSection } from "./project-ownership-section";

const projectId = "p-1";
const ada = { authorName: "Ada Lovelace", authorEmail: "ada@example.com" };
const grace = { authorName: "Grace Hopper", authorEmail: "grace@example.com" };

function renderSection(props: Partial<React.ComponentProps<typeof ProjectOwnershipSection>> = {}) {
  return render(<ProjectOwnershipSection projectId={projectId} {...props} />, { wrapper: createQueryWrapper() });
}

const ownership: Ownership = {
  knowledgeIslandCount: 1,
  files: [
    { path: "src/a.ts", owners: [{ ...ada, share: 1 }], isKnowledgeIsland: true },
    {
      path: "src/b.ts",
      owners: [
        { ...ada, share: 0.6 },
        { ...grace, share: 0.4 },
      ],
      isKnowledgeIsland: false,
    },
  ],
  directories: [{ path: "src", fileCount: 2, knowledgeIslandCount: 1, busFactor: 1, owners: [{ ...ada, share: 0.8 }, { ...grace, share: 0.2 }] }],
  project: { path: ".", fileCount: 2, knowledgeIslandCount: 1, busFactor: 1, owners: [{ ...ada, share: 0.8 }, { ...grace, share: 0.2 }] },
};

describe("ProjectOwnershipSection", () => {
  beforeEach(() => {
    getOwnership.mockReset();
  });

  it("shows an empty state when no commits have been ingested yet", async () => {
    getOwnership.mockResolvedValue(null);
    renderSection();

    expect(await screen.findByText(/no commits ingested yet/i)).toBeInTheDocument();
  });

  it("renders per-file ownership shares and flags knowledge islands", async () => {
    getOwnership.mockResolvedValue(ownership);
    renderSection();

    expect(await screen.findByText("src/a.ts")).toBeInTheDocument();
    expect(screen.getByText("src/b.ts")).toBeInTheDocument();
    expect(screen.getByText(/Ada Lovelace \(100%\)/)).toBeInTheDocument();
    expect(screen.getByText(/Ada Lovelace \(60%\).*Grace Hopper \(40%\)/)).toBeInTheDocument();
    expect(screen.getByText("Single owner")).toBeInTheDocument();
    expect(screen.getByText(/1 of 2 files has a single owner/)).toBeInTheDocument();
  });

  it("rolls ownership up per directory with a bus factor (FR-3.1 / FR-5.3)", async () => {
    getOwnership.mockResolvedValue(ownership);
    renderSection();

    const row = (await screen.findByRole("row", { name: /^src / })) ?? screen.getByText("src").closest("tr")!;
    expect(within(row).getByText("2")).toBeInTheDocument();
    expect(within(row).getByText("1", { selector: "span" })).toBeInTheDocument();
    expect(within(row).getByRole("img")).toHaveAccessibleName("Ada Lovelace 80%, Grace Hopper 20%");
  });

  it("links every file into the Graph tab (FR-5.4)", async () => {
    getOwnership.mockResolvedValue(ownership);
    renderSection();

    expect(await screen.findByRole("link", { name: "src/a.ts" })).toHaveAttribute("href", "/dashboard/projects/p-1/graph?path=src%2Fa.ts");
  });

  it("filters the file list to one author, and reports it when controlled", async () => {
    getOwnership.mockResolvedValue(ownership);
    const onAuthorFilterChange = vi.fn();
    const user = userEvent.setup();
    renderSection({ authorFilter: null, onAuthorFilterChange });

    await screen.findByText("src/a.ts");
    await user.selectOptions(screen.getByLabelText("Filter by author"), "grace@example.com");
    expect(onAuthorFilterChange).toHaveBeenCalledWith("grace@example.com");
  });

  it("applies a controlled author filter", async () => {
    getOwnership.mockResolvedValue(ownership);
    renderSection({ authorFilter: "grace@example.com" });

    expect(await screen.findByText("src/b.ts")).toBeInTheDocument();
    expect(screen.queryByText("src/a.ts")).not.toBeInTheDocument();
  });

  it("scopes each owner to its own file rather than aggregating into a cross-file ranking", async () => {
    // Same author appears on two separate files — a per-person leaderboard
    // would collapse these into one ranked entry; per-file scoping keeps
    // them as two independent rows instead.
    getOwnership.mockResolvedValue({
      ...ownership,
      knowledgeIslandCount: 2,
      files: [
        { path: "src/a.ts", owners: [{ ...ada, share: 1 }], isKnowledgeIsland: true },
        { path: "src/b.ts", owners: [{ ...ada, share: 1 }], isKnowledgeIsland: true },
      ],
    });
    renderSection();

    await screen.findByText("src/a.ts");
    expect(screen.getAllByText(/Ada Lovelace \(100%\)/)).toHaveLength(2);
  });
});
