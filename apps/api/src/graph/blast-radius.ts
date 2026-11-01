export interface BlastRadiusDependent {
  path: string;
  /** 1 = imports the selected file directly, 2 = imports something that does, ... */
  depth: number;
  /** The file at depth - 1 this one was reached through. */
  via: string;
}

export interface BlastRadius {
  path: string;
  /** Files the selected file imports directly. */
  dependencies: string[];
  /** Every file that would be affected by a change, nearest first. */
  dependents: BlastRadiusDependent[];
  /** True when the walk stopped at maxDepth with more left to visit. */
  truncated: boolean;
}

export const BLAST_RADIUS_MAX_DEPTH = 8;

/**
 * FR-3.3 — walks dependency edges backwards from one file: who imports it,
 * who imports them, and so on. Works on file paths, so a symbol-level 'uses'
 * edge counts the same as a file-level 'imports' edge — either way a change
 * to the target can break the source. Each file appears once, at the
 * shortest distance, so the list reads as "closest blast first".
 */
export function computeBlastRadius(
  edges: { fromPath: string; toPath: string }[],
  path: string,
  maxDepth = BLAST_RADIUS_MAX_DEPTH,
): BlastRadius {
  const importersOf = new Map<string, Set<string>>();
  const dependencies = new Set<string>();
  for (const edge of edges) {
    if (edge.fromPath === edge.toPath) continue;
    if (edge.fromPath === path) dependencies.add(edge.toPath);
    const set = importersOf.get(edge.toPath) ?? new Set<string>();
    set.add(edge.fromPath);
    importersOf.set(edge.toPath, set);
  }

  const seen = new Set<string>([path]);
  const dependents: BlastRadiusDependent[] = [];
  let frontier = [path];
  let depth = 0;
  let truncated = false;

  while (frontier.length > 0) {
    if (depth === maxDepth) {
      truncated = frontier.some((p) => [...(importersOf.get(p) ?? [])].some((importer) => !seen.has(importer)));
      break;
    }
    depth += 1;
    const next: string[] = [];
    for (const current of frontier) {
      for (const importer of [...(importersOf.get(current) ?? [])].sort()) {
        if (seen.has(importer)) continue;
        seen.add(importer);
        dependents.push({ path: importer, depth, via: current });
        next.push(importer);
      }
    }
    frontier = next;
  }

  return { path, dependencies: [...dependencies].sort(), dependents, truncated };
}
