import type { ChangedFile, FoldedFileEntry, TreeBlob } from "@pacer/shared";

// git's hash of an empty file. Every empty file shares it, so a matching
// blob says nothing about one being the other.
const EMPTY_BLOB_SHA = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";

/**
 * What changed between the stored tree and the real one, as ChangedFile rows.
 * Line counts are zero: a tree comparison has no diff, and attribution comes
 * from the commit stream anyway. Renames are recognised only by identical
 * blob sha, and paired in path order when several files share one.
 *
 * `current` is empty for a repo that has never synced, which makes the first
 * sync an all-`added` delta rather than a separate code path.
 */
export function diffTree(current: Pick<FoldedFileEntry, "path" | "nodeHash">[], target: TreeBlob[]): ChangedFile[] {
  const currentByPath = new Map(current.map((file) => [file.path, file.nodeHash]));
  const targetPaths = new Set(target.map((file) => file.path));

  const removedByBlob = new Map<string, string[]>();
  for (const file of [...current].sort((a, b) => a.path.localeCompare(b.path))) {
    if (targetPaths.has(file.path)) continue;
    removedByBlob.set(file.nodeHash, [...(removedByBlob.get(file.nodeHash) ?? []), file.path]);
  }

  const delta: ChangedFile[] = [];
  const entry = (path: string, blobSha: string, status: ChangedFile["status"], previousPath?: string): ChangedFile => ({
    path,
    blobSha,
    status,
    additions: 0,
    deletions: 0,
    changes: 0,
    ...(previousPath ? { previousPath } : {})
  });

  for (const file of [...target].sort((a, b) => a.path.localeCompare(b.path))) {
    const existing = currentByPath.get(file.path);
    if (existing === file.blobSha) continue;
    if (existing !== undefined) {
      delta.push(entry(file.path, file.blobSha, "modified"));
      continue;
    }
    const previousPath = file.blobSha === EMPTY_BLOB_SHA ? undefined : removedByBlob.get(file.blobSha)?.shift();
    delta.push(entry(file.path, file.blobSha, previousPath ? "renamed" : "added", previousPath));
  }

  for (const [blobSha, paths] of removedByBlob) {
    for (const path of paths) delta.push(entry(path, blobSha, "removed"));
  }

  return delta;
}
