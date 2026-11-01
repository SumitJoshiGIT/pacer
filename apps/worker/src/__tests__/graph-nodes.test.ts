import { describe, expect, it } from "vitest";
import { extractSymbolsByPath, resolveEdges, toFileNode } from "../pipeline/graph-nodes.js";
import type { CurrentNode } from "../pipeline/graph-store.js";

const file = (path: string): CurrentNode => ({ id: `file:${path}`, path, nodeType: "file", symbolName: null });
const symbol = (path: string, name: string): CurrentNode => ({ id: `sym:${path}#${name}`, path, nodeType: "symbol", symbolName: name });

function edgesFor(contents: Record<string, string>, nodes: CurrentNode[]) {
  const contentByPath = new Map(Object.entries(contents));
  return resolveEdges(contentByPath, extractSymbolsByPath(contentByPath), nodes);
}

describe("resolveEdges", () => {
  it("writes an imports edge to a file outside the delta", () => {
    expect(edgesFor({ "src/a.ts": `import "./b";` }, [file("src/a.ts"), file("src/b.ts")])).toEqual([
      { fromNodeId: "file:src/a.ts", toNodeId: "file:src/b.ts", edgeType: "imports" }
    ]);
  });

  it("drops an import that resolves to nothing", () => {
    expect(edgesFor({ "src/a.ts": `import "./missing";` }, [file("src/a.ts")])).toEqual([]);
  });

  it("writes a labeled uses edge when a symbol references an imported binding", () => {
    const content = `import { helper } from "./b";\nexport function run() {\n  helper();\n}`;
    const nodes = [file("src/a.ts"), symbol("src/a.ts", "run"), file("src/b.ts"), symbol("src/b.ts", "helper")];
    expect(edgesFor({ "src/a.ts": content }, nodes)).toContainEqual({
      fromNodeId: "sym:src/a.ts#run",
      toNodeId: "sym:src/b.ts#helper",
      edgeType: "uses",
      label: "helper"
    });
  });

  it("skips a uses edge for a renamed import binding", () => {
    const content = `import { helper as h } from "./b";\nexport function run() {\n  h();\n}`;
    const nodes = [file("src/a.ts"), symbol("src/a.ts", "run"), file("src/b.ts"), symbol("src/b.ts", "helper")];
    expect(edgesFor({ "src/a.ts": content }, nodes).filter((e) => e.edgeType === "uses")).toEqual([]);
  });
});

describe("toFileNode", () => {
  it("keeps previousPath so a fold can follow a rename", () => {
    const node = toFileNode("tree", "repo", "sha", { path: "new.ts", blobSha: "b", status: "renamed", additions: 0, deletions: 0, changes: 0, previousPath: "old.ts" });
    expect(node.metrics).toMatchObject({ status: "renamed", previousPath: "old.ts" });
  });
});
