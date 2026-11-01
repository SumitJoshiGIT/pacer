import { getInstallationToken } from "./app-auth.js";
import type { ChangedFile, GithubFileApiItem } from "./client.js";
import { mapFile } from "./client.js";
import { GITHUB_API, GithubApiError, githubRequest } from "./http.js";

export interface RepositoryRef {
  installationId: number;
  owner: string;
  repo: string;
}

export interface TreeBlob {
  path: string;
  blobSha: string;
  size: number;
}

export interface CommitSummary {
  sha: string;
  authorName: string | null;
  authorEmail: string | null;
  authoredAt: string | null;
  isMerge: boolean;
}

export interface CommitDetail extends CommitSummary {
  files: ChangedFile[];
}

export interface CommitGap {
  /** False when base isn't an ancestor of head (force-push): not a linear gap. */
  linear: boolean;
  commits: CommitSummary[];
}

interface CommitApiItem {
  sha: string;
  commit: { author?: { name?: string; email?: string; date?: string } | null };
  parents?: unknown[];
}

interface TreeApiEntry {
  path: string;
  type: "blob" | "tree" | "commit";
  sha: string;
  size?: number;
}

interface TreeApiResponse {
  tree: TreeApiEntry[];
  truncated: boolean;
}

const PER_PAGE = 100;
// GitHub lists at most 3,000 files for one commit.
const MAX_COMMIT_FILE_PAGES = 30;

function repoUrl({ owner, repo }: RepositoryRef, path: string): string {
  return `${GITHUB_API}/repos/${owner}/${repo}${path}`;
}

async function getJson<T>(ref: RepositoryRef, path: string): Promise<T> {
  const token = await getInstallationToken(ref.installationId);
  const res = await githubRequest(repoUrl(ref, path), token);
  return (await res.json()) as T;
}

function toCommitSummary(item: CommitApiItem): CommitSummary {
  const author = item.commit.author;
  return {
    sha: item.sha,
    authorName: author?.name ?? null,
    authorEmail: author?.email ?? null,
    authoredAt: author?.date ?? null,
    isMerge: (item.parents?.length ?? 0) > 1
  };
}

/** Throws GithubApiError with status 404 when the repo is gone or the app lost access. */
export async function getDefaultBranch(ref: RepositoryRef): Promise<string> {
  const body = await getJson<{ default_branch: string }>(ref, "");
  return body.default_branch;
}

/**
 * The branch's head commit, or null when it has none: GitHub answers 404 for a
 * missing branch and 409 for an empty repository, and neither is a failure.
 */
export async function getBranchHead(ref: RepositoryRef, branch: string): Promise<string | null> {
  try {
    const body = await getJson<{ object: { sha: string } }>(ref, `/git/ref/heads/${branch.split("/").map(encodeURIComponent).join("/")}`);
    return body.object.sha;
  } catch (err) {
    if (err instanceof GithubApiError && (err.status === 404 || err.status === 409)) return null;
    throw err;
  }
}

async function collectSubtree(ref: RepositoryRef, sha: string, prefix: string, out: TreeBlob[]): Promise<void> {
  const { tree } = await getJson<TreeApiResponse>(ref, `/git/trees/${sha}`);
  for (const entry of tree) {
    const path = `${prefix}${entry.path}`;
    if (entry.type === "blob") out.push({ path, blobSha: entry.sha, size: entry.size ?? 0 });
    else if (entry.type === "tree") await collectSubtree(ref, entry.sha, `${path}/`, out);
  }
}

/**
 * Every file at `sha`. Submodules (type 'commit') are skipped: they're other
 * repositories. The recursive endpoint truncates very large trees, and a
 * partial listing would read as mass deletion, so a truncated response falls
 * back to walking directories, one request each.
 */
export async function getRepositoryTree(ref: RepositoryRef, sha: string): Promise<TreeBlob[]> {
  const { tree, truncated } = await getJson<TreeApiResponse>(ref, `/git/trees/${sha}?recursive=1`);
  if (!truncated) {
    return tree
      .filter((entry) => entry.type === "blob")
      .map((entry) => ({ path: entry.path, blobSha: entry.sha, size: entry.size ?? 0 }));
  }
  const blobs: TreeBlob[] = [];
  await collectSubtree(ref, sha, "", blobs);
  return blobs;
}

/** Commits on `sha` newest first, optionally back to `since`, at most `max`. */
export async function listCommits(ref: RepositoryRef, sha: string, options: { since?: string; max: number }): Promise<CommitSummary[]> {
  const since = options.since ? `&since=${encodeURIComponent(options.since)}` : "";
  const commits: CommitSummary[] = [];
  for (let page = 1; commits.length < options.max; page++) {
    const items = await getJson<CommitApiItem[]>(ref, `/commits?sha=${sha}&per_page=${PER_PAGE}&page=${page}${since}`);
    commits.push(...items.map(toCommitSummary));
    if (items.length < PER_PAGE) break;
  }
  return commits.slice(0, options.max);
}

/** One commit's diff against its first parent, with every file GitHub will list. */
export async function getCommit(ref: RepositoryRef, sha: string): Promise<CommitDetail> {
  const files: GithubFileApiItem[] = [];
  let summary: CommitSummary | null = null;
  for (let page = 1; page <= MAX_COMMIT_FILE_PAGES; page++) {
    const body = await getJson<CommitApiItem & { files?: GithubFileApiItem[] }>(ref, `/commits/${sha}?per_page=${PER_PAGE}&page=${page}`);
    summary ??= toCommitSummary(body);
    const pageFiles = body.files ?? [];
    files.push(...pageFiles);
    if (pageFiles.length < PER_PAGE) break;
  }
  return { ...summary!, files: files.map(mapFile) };
}

/**
 * The commits between two points. A 404 means `base` no longer exists on
 * GitHub, which is what a force-push leaves behind, so that and a diverged
 * history both report `linear: false` rather than failing the caller.
 */
export async function compareCommits(ref: RepositoryRef, base: string, head: string, max: number): Promise<CommitGap> {
  const commits: CommitSummary[] = [];
  try {
    for (let page = 1; commits.length < max; page++) {
      const body = await getJson<{ status: string; commits: CommitApiItem[] }>(
        ref,
        `/compare/${base}...${head}?per_page=${PER_PAGE}&page=${page}`
      );
      if (body.status !== "ahead" && body.status !== "identical") return { linear: false, commits: [] };
      commits.push(...body.commits.map(toCommitSummary));
      if (body.commits.length < PER_PAGE) break;
    }
  } catch (err) {
    if (err instanceof GithubApiError && err.status === 404) return { linear: false, commits: [] };
    throw err;
  }
  return { linear: true, commits: commits.slice(0, max) };
}

export interface ListedIssue {
  id: number;
  number: number;
  isPullRequest: boolean;
  title: string;
  body: string | null;
  updatedAt: string;
}

export interface ListedComment {
  id: number;
  body: string | null;
  updatedAt: string;
  /** Review comments only. */
  path?: string;
  authorLogin?: string | null;
  startLine?: number | null;
  line?: number | null;
  pullRequestUrl?: string;
}

export interface ListedReview {
  id: number;
  body: string | null;
  authorLogin: string | null;
}

interface IssueApiItem {
  id: number;
  number: number;
  title: string;
  body: string | null;
  updated_at: string;
  pull_request?: unknown;
}

interface CommentApiItem {
  id: number;
  body: string | null;
  updated_at: string;
  path?: string;
  user?: { login?: string } | null;
  start_line?: number | null;
  line?: number | null;
}

async function listPaged<T>(ref: RepositoryRef, path: string, max: number): Promise<T[]> {
  const items: T[] = [];
  const separator = path.includes("?") ? "&" : "?";
  for (let page = 1; items.length < max; page++) {
    const pageItems = await getJson<T[]>(ref, `${path}${separator}per_page=${PER_PAGE}&page=${page}`);
    items.push(...pageItems);
    if (pageItems.length < PER_PAGE) break;
  }
  return items.slice(0, max);
}

// All three listings sort oldest-update first so that a capped result is a
// clean prefix: the caller can resume from its last item's updatedAt.
const updatedSince = (since: string) => `since=${encodeURIComponent(since)}&sort=updated&direction=asc`;

/** Issues and pull requests updated since `since`, oldest update first. */
export async function listIssues(ref: RepositoryRef, since: string, max: number): Promise<ListedIssue[]> {
  const items = await listPaged<IssueApiItem>(ref, `/issues?state=all&${updatedSince(since)}`, max);
  return items.map((item) => ({
    id: item.id,
    number: item.number,
    isPullRequest: item.pull_request !== undefined,
    title: item.title,
    body: item.body,
    updatedAt: item.updated_at
  }));
}

function toListedComment(item: CommentApiItem): ListedComment {
  return {
    id: item.id,
    body: item.body,
    updatedAt: item.updated_at,
    ...(item.path ? { path: item.path } : {}),
    authorLogin: item.user?.login ?? null,
    startLine: item.start_line ?? null,
    line: item.line ?? null
  };
}

export async function listIssueComments(ref: RepositoryRef, since: string, max: number): Promise<ListedComment[]> {
  return (await listPaged<CommentApiItem>(ref, `/issues/comments?${updatedSince(since)}`, max)).map(toListedComment);
}

export async function listReviewComments(ref: RepositoryRef, since: string, max: number): Promise<ListedComment[]> {
  return (await listPaged<CommentApiItem>(ref, `/pulls/comments?${updatedSince(since)}`, max)).map(toListedComment);
}

/** GitHub has no repository-wide or `since` listing for reviews: it's per PR. */
export async function listPullRequestReviews(ref: RepositoryRef, pullNumber: number): Promise<ListedReview[]> {
  const items = await listPaged<{ id: number; body: string | null; user?: { login?: string } | null }>(ref, `/pulls/${pullNumber}/reviews`, 300);
  return items.map((item) => ({ id: item.id, body: item.body, authorLogin: item.user?.login ?? null }));
}
