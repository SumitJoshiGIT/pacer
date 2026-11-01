import { getInstallationToken } from "./app-auth.js";
import { GithubApiError, githubRequest } from "./http.js";

export interface ChangedFile {
  path: string;
  status: "added" | "removed" | "modified" | "renamed" | "copied" | "changed" | "unchanged";
  additions: number;
  deletions: number;
  changes: number;
  /** GitHub's blob sha for this file's new content — distinct from the commit sha. */
  blobSha: string;
  previousPath?: string;
}

export interface GithubFileApiItem {
  filename: string;
  status: ChangedFile["status"];
  additions: number;
  deletions: number;
  changes: number;
  sha: string;
  previous_filename?: string;
}

export function mapFile(item: GithubFileApiItem): ChangedFile {
  return {
    path: item.filename,
    status: item.status,
    additions: item.additions,
    deletions: item.deletions,
    changes: item.changes,
    blobSha: item.sha,
    ...(item.previous_filename ? { previousPath: item.previous_filename } : {})
  };
}

// 100/page × 3 pages caps a PR's diff at 300 files. This only feeds review
// comment anchors; the current tree comes from repository sync, uncapped.
const MAX_PAGES = 3;

/**
 * Fetches one blob's raw text content via the Git Blobs API, for transient
 * use only (e.g. import parsing) — never persisted to Postgres, matching
 * the "no raw code in the graph" storage rule (Chapter 8). Returns null on
 * a >1MB blob (GitHub's Blobs API rejects those, and this is best-effort
 * static analysis, not a hard requirement) or if the content isn't valid
 * UTF-8 text (binary files, no imports to extract anyway).
 */
export async function getFileContent(installationId: number, owner: string, repo: string, blobSha: string): Promise<string | null> {
  const token = await getInstallationToken(installationId);
  let res: Response;
  try {
    res = await githubRequest(`https://api.github.com/repos/${owner}/${repo}/git/blobs/${blobSha}`, token);
  } catch (err) {
    // e.g. blob too large for this API. Rate limits and outages still throw.
    if (err instanceof GithubApiError && (err.status === 404 || err.status === 422)) return null;
    throw err;
  }
  const body = (await res.json()) as { content: string; encoding: string };
  if (body.encoding !== "base64") return null;
  try {
    return Buffer.from(body.content, "base64").toString("utf8");
  } catch {
    return null;
  }
}

/** Changed files for a pull request — the pull_request-event case. */
export async function getPullRequestChangedFiles(
  installationId: number,
  owner: string,
  repo: string,
  pullNumber: number
): Promise<ChangedFile[]> {
  const token = await getInstallationToken(installationId);
  const files: ChangedFile[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await githubRequest(
      `https://api.github.com/repos/${owner}/${repo}/pulls/${pullNumber}/files?page=${page}&per_page=100`,
      token
    );
    const pageFiles = (await res.json()) as GithubFileApiItem[];
    files.push(...pageFiles.map(mapFile));
    if (pageFiles.length < 100) break;
    if (page === MAX_PAGES) {
      console.warn("[shared][github] PR files result truncated at page cap", { owner, repo, pullNumber, page });
    }
  }
  return files;
}
