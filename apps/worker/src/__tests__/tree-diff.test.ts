import { describe, expect, it } from "vitest";
import { diffTree } from "../pipeline/tree-diff.js";

const EMPTY = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";
const cur = (path: string, nodeHash: string) => ({ path, nodeHash });
const blob = (path: string, blobSha: string) => ({ path, blobSha, size: 1 });
const summary = (rows: ReturnType<typeof diffTree>) => rows.map((r) => [r.status, r.path, r.previousPath].filter(Boolean).join(" "));

describe("diffTree", () => {
  it("makes a first sync all additions", () => {
    expect(summary(diffTree([], [blob("b.ts", "2"), blob("a.ts", "1")]))).toEqual(["added a.ts", "added b.ts"]);
  });

  it("is empty when the trees match", () => {
    expect(diffTree([cur("a.ts", "1")], [blob("a.ts", "1")])).toEqual([]);
  });

  it("detects modified and removed files", () => {
    const rows = diffTree([cur("a.ts", "1"), cur("gone.ts", "9")], [blob("a.ts", "2")]);
    expect(summary(rows)).toEqual(["modified a.ts", "removed gone.ts"]);
  });

  it("records the old blob on a removal", () => {
    expect(diffTree([cur("gone.ts", "9")], [])[0].blobSha).toBe("9");
  });

  it("pairs a same-blob add and remove as a rename", () => {
    expect(summary(diffTree([cur("old.ts", "1")], [blob("new.ts", "1")]))).toEqual(["renamed new.ts old.ts"]);
  });

  it("pairs several same-blob files one to one and leaves the excess", () => {
    const rows = diffTree([cur("a1", "1"), cur("a2", "1")], [blob("b1", "1"), blob("b2", "1"), blob("b3", "1")]);
    expect(summary(rows)).toEqual(["renamed b1 a1", "renamed b2 a2", "added b3"]);
  });

  it("treats a copy as an add, since the original still exists", () => {
    expect(summary(diffTree([cur("a.ts", "1")], [blob("a.ts", "1"), blob("copy.ts", "1")]))).toEqual(["added copy.ts"]);
  });

  it("never treats empty files as renames of each other", () => {
    expect(summary(diffTree([cur("old/__init__.py", EMPTY)], [blob("new/__init__.py", EMPTY)]))).toEqual([
      "added new/__init__.py",
      "removed old/__init__.py"
    ]);
  });
});
