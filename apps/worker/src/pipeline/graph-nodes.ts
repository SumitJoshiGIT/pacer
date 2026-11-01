import { createHash } from "node:crypto";
import type { ChangedFile } from "@pacer/shared";
import { computeEmbeddingId } from "./embeddings.js";
import type { CurrentNode, DependencyEdgeInput, TreeNodeInput } from "./graph-store.js";
import { extractImportSpecifiers, resolveImportCandidates } from "./import-extractor.js";
import { extractNamedImports, extractTopLevelSymbols, spanReferencesName, type ExtractedSymbol } from "./symbol-extractor.js";

/**
 * `importCandidates` records the paths a parsed file could import, resolved or
 * not, so that when one of them appears later the sync can find this file
 * without re-reading the whole repository. See GraphStore.findImportersOf.
 */
export function toFileNode(commitTreeId: string, repositoryId: string, commitSha: string, file: ChangedFile, importCandidates?: string[]): TreeNodeInput {
  return {
    commitTreeId,
    nodeType: "file",
    path: file.path,
    nodeHash: file.blobSha,
    metrics: {
      status: file.status,
      additions: file.additions,
      deletions: file.deletions,
      changes: file.changes,
      ...(file.previousPath ? { previousPath: file.previousPath } : {}),
      ...(importCandidates?.length ? { importCandidates } : {})
    },
    embeddingId: computeEmbeddingId({ repoId: repositoryId, commitSha, filePath: file.path, nodeHash: file.blobSha, sourceType: "code" })
  };
}

/**
 * GitHub exposes no blob hash for a line range, so a symbol's node_hash mixes
 * its file's blob sha with its identity and span: it changes whenever the file
 * changes or the symbol moves, the role node_hash plays for files.
 */
export function toSymbolNode(commitTreeId: string, repositoryId: string, commitSha: string, file: ChangedFile, symbol: ExtractedSymbol): TreeNodeInput {
  const nodeHash = createHash("sha256").update(`${file.blobSha}:${symbol.name}:${symbol.startLine}-${symbol.endLine}`).digest("hex");
  return {
    commitTreeId,
    nodeType: "symbol",
    path: file.path,
    symbolName: symbol.name,
    nodeHash,
    metrics: { kind: symbol.kind, startLine: symbol.startLine, endLine: symbol.endLine },
    embeddingId: computeEmbeddingId({ repoId: repositoryId, commitSha, filePath: `${file.path}#${symbol.name}`, nodeHash, sourceType: "code" })
  };
}

export function extractSymbolsByPath(contentByPath: ReadonlyMap<string, string>): Map<string, ExtractedSymbol[]> {
  const symbolsByPath = new Map<string, ExtractedSymbol[]>();
  for (const [path, content] of contentByPath) symbolsByPath.set(path, extractTopLevelSymbols(content));
  return symbolsByPath;
}

/**
 * Best-effort "imports" (file to file) and "uses" (symbol to symbol) edges for
 * the files just parsed. Regex-based and relative-imports-only (see
 * import-extractor.ts, symbol-extractor.ts). Targets come from the whole
 * current graph, so an edge can reach a file this sync didn't touch. The
 * content map can include unchanged importers of newly added files, whose
 * nodes are their existing current ones.
 *
 * A renamed import (`import { helper as h }`) is matched on the local name, so
 * it finds no symbol called `h` and the edge is skipped rather than guessed.
 */
export function resolveEdges(
  contentByPath: ReadonlyMap<string, string>,
  symbolsByPath: ReadonlyMap<string, ExtractedSymbol[]>,
  currentNodes: CurrentNode[]
): DependencyEdgeInput[] {
  const fileIds = new Map<string, string>();
  const symbolIds = new Map<string, string>();
  for (const node of currentNodes) {
    if (node.nodeType === "file") fileIds.set(node.path, node.id);
    else if (node.nodeType === "symbol" && node.symbolName) symbolIds.set(`${node.path}#${node.symbolName}`, node.id);
  }

  const edges: DependencyEdgeInput[] = [];
  for (const [path, content] of contentByPath) {
    const fromFileId = fileIds.get(path);
    if (fromFileId) {
      for (const specifier of extractImportSpecifiers(content)) {
        const toFileId = resolveImportCandidates(path, specifier).map((candidate) => fileIds.get(candidate)).find(Boolean);
        if (toFileId) edges.push({ fromNodeId: fromFileId, toNodeId: toFileId, edgeType: "imports" });
      }
    }

    const symbols = symbolsByPath.get(path) ?? [];
    const namedImports = extractNamedImports(content);
    if (symbols.length === 0 || namedImports.length === 0) continue;
    const lines = content.split("\n");

    for (const symbol of symbols) {
      const fromSymbolId = symbolIds.get(`${path}#${symbol.name}`);
      if (!fromSymbolId) continue;
      for (const namedImport of namedImports) {
        for (const localName of namedImport.names) {
          if (!spanReferencesName(lines, symbol, localName)) continue;
          const toSymbolId = resolveImportCandidates(path, namedImport.specifier)
            .map((candidate) => symbolIds.get(`${candidate}#${localName}`))
            .find(Boolean);
          if (toSymbolId) edges.push({ fromNodeId: fromSymbolId, toNodeId: toSymbolId, edgeType: "uses", label: localName });
        }
      }
    }
  }
  return edges;
}
