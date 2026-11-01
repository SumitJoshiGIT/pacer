import { describe, expect, it, vi } from "vitest";
import { foldChurn, foldDirectoryOwnership, foldFileTree, foldProjectOwnership, foldImpact, foldOwnership, getPathOwners, type OwnershipHistoryRow } from "../fold-ownership.js";

describe("foldOwnership", () => {
  const row = (overrides: Partial<OwnershipHistoryRow>): OwnershipHistoryRow => ({
    path: "a.ts",
    node_type: "file",
    node_hash: "blob",
    metrics: { status: "added", additions: 10 },
    author_name: null,
    author_email: null,
    ...overrides
  });

  it("splits share proportionally to additions across authors on the same file", () => {
    const [entry] = foldOwnership([
      row({ author_name: "Ada", author_email: "ada@example.com", metrics: { status: "added", additions: 90 } }),
      row({ author_name: "Grace", author_email: "grace@example.com", metrics: { status: "modified", additions: 10 } })
    ]);
    expect(entry.owners).toEqual([
      { authorName: "Ada", authorEmail: "ada@example.com", share: 0.9 },
      { authorName: "Grace", authorEmail: "grace@example.com", share: 0.1 }
    ]);
    expect(entry.isKnowledgeIsland).toBe(false);
  });

  it("is a knowledge island when a single author reaches the 95% threshold", () => {
    const [entry] = foldOwnership([row({ author_name: "Ada", author_email: "ada@example.com", metrics: { status: "added", additions: 100 } })]);
    expect(entry.isKnowledgeIsland).toBe(true);
  });

  it("is not a knowledge island when no single author reaches the 95% threshold", () => {
    const [entry] = foldOwnership([
      row({ author_name: "Ada", author_email: "ada@example.com", metrics: { status: "added", additions: 60 } }),
      row({ author_name: "Grace", author_email: "grace@example.com", metrics: { status: "modified", additions: 40 } })
    ]);
    expect(entry.isKnowledgeIsland).toBe(false);
  });

  it("carries authorship weight across a rename", () => {
    const [entry] = foldOwnership([
      row({ path: "old.ts", author_email: "ada@example.com", metrics: { status: "added", additions: 50 } }),
      row({ path: "new.ts", author_email: "ada@example.com", metrics: { status: "renamed", previousPath: "old.ts", additions: 0 } })
    ]);
    expect(entry.path).toBe("new.ts");
    expect(entry.owners).toEqual([{ authorName: null, authorEmail: "ada@example.com", share: 1 }]);
  });

  it("resets weight when a file is deleted then re-added, crediting only the new author", () => {
    const [entry] = foldOwnership([
      row({ author_email: "ada@example.com", metrics: { status: "added", additions: 100 } }),
      row({ author_email: "ada@example.com", metrics: { status: "removed" } }),
      row({ author_email: "grace@example.com", metrics: { status: "added", additions: 20 } })
    ]);
    expect(entry.owners).toEqual([{ authorName: null, authorEmail: "grace@example.com", share: 1 }]);
  });

  it("excludes files that no longer exist", () => {
    const entries = foldOwnership([
      row({ path: "gone.ts", metrics: { status: "added", additions: 10 } }),
      row({ path: "gone.ts", metrics: { status: "removed" } })
    ]);
    expect(entries).toEqual([]);
  });
});

describe("foldImpact", () => {
  const row = (overrides: Partial<OwnershipHistoryRow>): OwnershipHistoryRow => ({
    path: "src/a.ts",
    node_type: "file",
    node_hash: "blob",
    metrics: { status: "added", additions: 10, deletions: 0 },
    author_name: null,
    author_email: null,
    ...overrides
  });

  it("sums diff size into churnAdjustedDiffSize, scoped per author and top-level directory", () => {
    const entries = foldImpact([
      row({ author_email: "ada@example.com", metrics: { status: "added", additions: 10, deletions: 2 } }),
      row({ path: "src/b.ts", author_email: "ada@example.com", metrics: { status: "added", additions: 5, deletions: 0 } })
    ]);
    expect(entries).toEqual([
      {
        authorName: null,
        authorEmail: "ada@example.com",
        pathPrefix: "src",
        score: 17,
        components: { churnAdjustedDiffSize: 17, hotspotProximity: 0, reviewEngagement: null }
      }
    ]);
  });

  it('groups top-level directory-less files under "root"', () => {
    const [entry] = foldImpact([row({ path: "README.md", author_email: "ada@example.com" })]);
    expect(entry.pathPrefix).toBe("root");
  });

  it("adds a hotspotProximity bonus for files with more than one owner", () => {
    const entries = foldImpact([
      row({ author_email: "ada@example.com", metrics: { status: "added", additions: 10, deletions: 0 } }),
      row({ author_email: "grace@example.com", metrics: { status: "modified", additions: 5, deletions: 0 } })
    ]);
    expect(entries.every((e) => e.components.hotspotProximity === 1)).toBe(true);
  });

  it("leaves reviewEngagement null, never a fake zero standing in for real data", () => {
    const [entry] = foldImpact([row({ author_email: "ada@example.com" })]);
    expect(entry.components.reviewEngagement).toBeNull();
  });

  it("excludes diffs against files that no longer exist", () => {
    const entries = foldImpact([
      row({ author_email: "ada@example.com", metrics: { status: "added", additions: 10, deletions: 0 } }),
      row({ author_email: "ada@example.com", metrics: { status: "removed" } })
    ]);
    expect(entries).toEqual([]);
  });

  it("is not sorted by score, so the response never reads as a ranking (NFR-4.1)", () => {
    const entries = foldImpact([
      row({ path: "a-dir/x.ts", author_email: "zzz@example.com", metrics: { status: "added", additions: 1000, deletions: 0 } }),
      row({ path: "b-dir/y.ts", author_email: "aaa@example.com", metrics: { status: "added", additions: 1, deletions: 0 } })
    ]);
    expect(entries.map((e) => e.pathPrefix)).toEqual(["a-dir", "b-dir"]);
  });
});

describe("getPathOwners", () => {
  it("returns [] when the path has no history", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const owners = await getPathOwners({ query } as never, "repo-1", "src/gone.ts");
    expect(owners).toEqual([]);
  });

  it("scopes the query to the given repository and path", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    await getPathOwners({ query } as never, "repo-1", "src/a.ts");
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain("tn.path = $2");
    expect(params).toEqual(["repo-1", "src/a.ts"]);
  });

  it("folds the fetched rows into owners for that one path", async () => {
    const query = vi.fn().mockResolvedValue({
      rows: [
        {
          path: "src/a.ts",
          node_type: "file",
          node_hash: "blob",
          metrics: { status: "added", additions: 100 },
          author_name: "Ada",
          author_email: "ada@example.com"
        }
      ]
    });

    const owners = await getPathOwners({ query } as never, "repo-1", "src/a.ts");

    expect(owners).toEqual([{ authorName: "Ada", authorEmail: "ada@example.com", share: 1 }]);
  });
});

describe("foldFileTree", () => {
  it("accumulates files added across multiple commits", () => {
    const files = foldFileTree([
      { path: "a.ts", node_type: "file", node_hash: "blob-a", metrics: { status: "added" } },
      { path: "b.ts", node_type: "file", node_hash: "blob-b", metrics: { status: "added" } },
    ]);
    expect(files.map((f) => f.path)).toEqual(["a.ts", "b.ts"]);
  });

  it("removes a file when a later commit deletes it", () => {
    const files = foldFileTree([
      { path: "a.ts", node_type: "file", node_hash: "blob-a", metrics: { status: "added" } },
      { path: "a.ts", node_type: "file", node_hash: "blob-a", metrics: { status: "removed" } },
    ]);
    expect(files).toEqual([]);
  });

  it("replaces the old path with the new one on rename", () => {
    const files = foldFileTree([
      { path: "old.ts", node_type: "file", node_hash: "blob-1", metrics: { status: "added" } },
      { path: "new.ts", node_type: "file", node_hash: "blob-1", metrics: { status: "renamed", previousPath: "old.ts" } },
    ]);
    expect(files).toEqual([{ path: "new.ts", nodeType: "file", nodeHash: "blob-1", metrics: { status: "renamed", previousPath: "old.ts" } }]);
  });

  it("nets to present when a file is deleted then re-added in a later commit", () => {
    const files = foldFileTree([
      { path: "a.ts", node_type: "file", node_hash: "blob-1", metrics: { status: "added" } },
      { path: "a.ts", node_type: "file", node_hash: "blob-1", metrics: { status: "removed" } },
      { path: "a.ts", node_type: "file", node_hash: "blob-2", metrics: { status: "added" } },
    ]);
    expect(files).toEqual([{ path: "a.ts", nodeType: "file", nodeHash: "blob-2", metrics: { status: "added" } }]);
  });

  it("leaves the old path in place when a rename has no previousPath recorded", () => {
    const files = foldFileTree([
      { path: "old.ts", node_type: "file", node_hash: "blob-1", metrics: { status: "added" } },
      { path: "new.ts", node_type: "file", node_hash: "blob-1", metrics: { status: "renamed" } },
    ]);
    expect(files.map((f) => f.path)).toEqual(["new.ts", "old.ts"]);
  });
});

describe("currentPaths gating", () => {
  const row = (path: string, status: string, additions = 5): OwnershipHistoryRow => ({
    path,
    node_type: "file",
    node_hash: "h",
    metrics: { status, additions },
    author_name: "Ada",
    author_email: "ada@example.com"
  });

  it("omits paths the commit stream believes exist but the current tree doesn't", () => {
    const entries = foldOwnership([row("kept.ts", "added"), row("gone.ts", "added")], new Set(["kept.ts"]));
    expect(entries.map((e) => e.path)).toEqual(["kept.ts"]);
  });

  it("omits current files with no recorded commits instead of inventing an owner", () => {
    expect(foldOwnership([row("a.ts", "added")], new Set(["a.ts", "older-than-window.ts"])).map((e) => e.path)).toEqual(["a.ts"]);
  });

  it("drops those paths from impact too", () => {
    const entries = foldImpact([row("src/kept.ts", "added", 3), row("lib/gone.ts", "added", 100)], new Set(["src/kept.ts"]));
    expect(entries.map((e) => e.pathPrefix)).toEqual(["src"]);
  });

  it("keeps the old behaviour when no gate is passed", () => {
    expect(foldOwnership([row("a.ts", "added")]).map((e) => e.path)).toEqual(["a.ts"]);
  });
});

describe("foldDirectoryOwnership", () => {
  const ada = { authorName: "Ada", authorEmail: "ada@x.io" };
  const grace = { authorName: "Grace", authorEmail: "grace@x.io" };

  it("rolls each file up to every ancestor directory, and root-level files to 'root'", () => {
    const dirs = foldDirectoryOwnership([
      { path: "src/auth/a.ts", owners: [{ ...ada, share: 1 }], isKnowledgeIsland: true },
      { path: "src/b.ts", owners: [{ ...grace, share: 1 }], isKnowledgeIsland: true },
      { path: "README.md", owners: [{ ...ada, share: 1 }], isKnowledgeIsland: true }
    ]);
    expect(dirs.map((d) => [d.path, d.fileCount])).toEqual([
      ["root", 1],
      ["src", 2],
      ["src/auth", 1]
    ]);
  });

  it("averages shares across files so a directory's owners sum to 1", () => {
    const [src] = foldDirectoryOwnership([
      { path: "src/a.ts", owners: [{ ...ada, share: 1 }], isKnowledgeIsland: true },
      { path: "src/b.ts", owners: [{ ...ada, share: 0.5 }, { ...grace, share: 0.5 }], isKnowledgeIsland: false }
    ]);
    expect(src.owners).toEqual([
      { ...ada, share: 0.75 },
      { ...grace, share: 0.25 }
    ]);
    expect(src.knowledgeIslandCount).toBe(1);
  });

  it("bus factor is the fewest owners covering half the directory", () => {
    const [src] = foldDirectoryOwnership([
      { path: "src/a.ts", owners: [{ ...ada, share: 0.4 }, { ...grace, share: 0.3 }, { authorName: "Linus", authorEmail: "l@x.io", share: 0.3 }], isKnowledgeIsland: false }
    ]);
    expect(src.busFactor).toBe(2);
    expect(foldDirectoryOwnership([{ path: "src/a.ts", owners: [{ ...ada, share: 1 }], isKnowledgeIsland: true }])[0].busFactor).toBe(1);
  });

  it("folds the whole project as one module, and an empty project to a bus factor of 0", () => {
    const project = foldProjectOwnership([
      { path: "src/a.ts", owners: [{ ...ada, share: 1 }], isKnowledgeIsland: true },
      { path: "docs/b.md", owners: [{ ...grace, share: 1 }], isKnowledgeIsland: true }
    ]);
    expect(project).toMatchObject({ path: ".", fileCount: 2, knowledgeIslandCount: 2, busFactor: 1 });
    expect(foldProjectOwnership([])).toEqual({ path: ".", fileCount: 0, knowledgeIslandCount: 0, busFactor: 0, owners: [] });
  });
});

describe("foldChurn", () => {
  const row = (path: string, status: string, additions = 10, deletions = 2, extra: Partial<OwnershipHistoryRow> = {}): OwnershipHistoryRow => ({
    path,
    node_type: "file",
    node_hash: "blob",
    author_name: null,
    author_email: "ada@x.io",
    ...extra,
    metrics: { status, additions, deletions, ...(extra.metrics ?? {}) }
  });

  it("sums additions and deletions, counts changes and distinct authors, keeps the latest date", () => {
    const [a] = foldChurn([
      row("a.ts", "added", 10, 0, { authored_at: "2026-01-01T00:00:00.000Z" }),
      row("a.ts", "modified", 5, 5, { authored_at: "2026-03-01T00:00:00.000Z", author_email: "grace@x.io" }),
      row("a.ts", "modified", 1, 1, { authored_at: "2026-02-01T00:00:00.000Z" })
    ]);
    expect(a).toEqual({ path: "a.ts", churn: 22, changes: 3, authorCount: 2, lastChangedAt: "2026-03-01T00:00:00.000Z" });
  });

  it("resets on deletion and carries across a rename, like ownership", () => {
    const entries = foldChurn([
      row("old.ts", "added", 10, 0),
      row("new.ts", "renamed", 1, 1, { metrics: { previousPath: "old.ts" } }),
      row("gone.ts", "added", 50, 0),
      row("gone.ts", "removed", 0, 50),
      row("gone.ts", "added", 1, 0)
    ]);
    expect(entries).toEqual([
      expect.objectContaining({ path: "gone.ts", churn: 1, changes: 1 }),
      expect.objectContaining({ path: "new.ts", churn: 12, changes: 2 })
    ]);
  });

  it("reports only current paths when gated", () => {
    expect(foldChurn([row("a.ts", "added"), row("b.ts", "added")], new Set(["b.ts"])).map((e) => e.path)).toEqual(["b.ts"]);
  });
});

describe("foldImpact with a window", () => {
  const row = (path: string, authored_at: string | null, author_email: string, additions = 10): OwnershipHistoryRow => ({
    path,
    node_type: "file",
    node_hash: "blob",
    metrics: { status: "added", additions, deletions: 0 },
    author_name: null,
    author_email,
    authored_at
  });

  it("sums only diffs authored inside the window, dropping undated rows", () => {
    const entries = foldImpact(
      [row("src/a.ts", "2026-01-01T00:00:00.000Z", "ada@x.io", 100), row("src/a.ts", "2026-06-01T00:00:00.000Z", "ada@x.io", 5), row("src/b.ts", null, "grace@x.io", 7)],
      undefined,
      { since: new Date("2026-05-01T00:00:00.000Z") }
    );
    expect(entries).toEqual([expect.objectContaining({ authorEmail: "ada@x.io", pathPrefix: "src", components: expect.objectContaining({ churnAdjustedDiffSize: 5 }) })]);
  });

  it("still counts owners from the whole history for hotspotProximity", () => {
    const entries = foldImpact(
      [row("src/a.ts", "2026-01-01T00:00:00.000Z", "grace@x.io", 100), row("src/a.ts", "2026-06-01T00:00:00.000Z", "ada@x.io", 5)],
      undefined,
      { since: new Date("2026-05-01T00:00:00.000Z") }
    );
    expect(entries).toEqual([expect.objectContaining({ authorEmail: "ada@x.io", components: expect.objectContaining({ hotspotProximity: 1 }) })]);
  });
});
