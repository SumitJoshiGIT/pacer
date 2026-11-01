import { describe, expect, it, vi } from "vitest";
import { foldFileTree, foldImpact, foldOwnership, getPathOwners, type OwnershipHistoryRow } from "../fold-ownership.js";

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
