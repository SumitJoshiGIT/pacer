import { GithubApiError, type CommitDetail, type RepositoryRef, type TreeBlob } from "@pacer/shared";
import { vi } from "vitest";
import type { GithubApi } from "../processors/repository-sync.js";

type Files = Record<string, string>;

export interface FakeCommit {
  sha: string;
  files: Files;
  author?: string;
  date?: string;
  parent?: string | null;
}

const blobSha = (content: string) => `blob:${content}`;

/**
 * An in-memory repository behind the GithubApi surface. Tests move the branch
 * with `commit`/`forcePush`; the syncer sees it only through the same calls it
 * makes in production, so each test is really "GitHub ended up here".
 */
export class FakeGithub {
  defaultBranch = "main";
  head: string | null = null;
  commits = new Map<string, FakeCommit>();
  private branchOrder: string[] = [];

  commit(sha: string, files: Files, options: Omit<FakeCommit, "sha" | "files"> = {}): void {
    this.commits.set(sha, { sha, files, parent: this.head, date: "2026-01-01T00:00:00Z", author: "Ada", ...options });
    this.branchOrder.push(sha);
    this.head = sha;
  }

  forcePush(sha: string, files: Files): void {
    this.commits.set(sha, { sha, files, parent: null, date: "2026-02-01T00:00:00Z", author: "Ada" });
    this.branchOrder = [sha];
    this.head = sha;
  }

  private filesOf(sha: string): Files {
    const commit = this.commits.get(sha);
    if (!commit) throw new GithubApiError(404, sha, "no such commit");
    return commit.files;
  }

  private diff(sha: string): CommitDetail["files"] {
    const commit = this.commits.get(sha)!;
    const before = commit.parent ? this.filesOf(commit.parent) : {};
    const files: CommitDetail["files"] = [];
    for (const [path, content] of Object.entries(commit.files)) {
      if (before[path] === content) continue;
      const lines = content.split("\n").length;
      files.push({ path, blobSha: blobSha(content), status: path in before ? "modified" : "added", additions: lines, deletions: 0, changes: lines });
    }
    for (const path of Object.keys(before)) {
      if (!(path in commit.files)) files.push({ path, blobSha: blobSha(before[path]), status: "removed", additions: 0, deletions: 1, changes: 1 });
    }
    return files;
  }

  private summary(sha: string) {
    const commit = this.commits.get(sha)!;
    return { sha, authorName: commit.author ?? null, authorEmail: commit.author ? `${commit.author.toLowerCase()}@x.io` : null, authoredAt: commit.date ?? null, isMerge: false };
  }

  api = {
    getDefaultBranch: vi.fn(async (_ref: RepositoryRef) => this.defaultBranch),
    getBranchHead: vi.fn(async (_ref: RepositoryRef, _branch: string) => this.head),
    getRepositoryTree: vi.fn(async (_ref: RepositoryRef, sha: string): Promise<TreeBlob[]> =>
      Object.entries(this.filesOf(sha)).map(([path, content]) => ({ path, blobSha: blobSha(content), size: content.length }))
    ),
    getFileContent: vi.fn(async (_ref: RepositoryRef, sha: string) => (sha.startsWith("blob:") ? sha.slice("blob:".length) : null)),
    getArchiveFiles: vi.fn(async (_ref: RepositoryRef, sha: string, wanted: ReadonlySet<string>) =>
      new Map(Object.entries(this.filesOf(sha)).filter(([path]) => wanted.has(path)))
    ),
    compareCommits: vi.fn(async (_ref: RepositoryRef, base: string, head: string, max: number) => {
      const from = this.branchOrder.indexOf(base);
      const to = this.branchOrder.indexOf(head);
      if (from === -1 || to === -1 || from > to) return { linear: false, commits: [] };
      return { linear: true, commits: this.branchOrder.slice(from + 1, to + 1).slice(0, max).map((sha) => this.summary(sha)) };
    }),
    listCommits: vi.fn(async (_ref: RepositoryRef, _sha: string, options: { since?: string; max: number }) => {
      const since = options.since ? Date.parse(options.since) : 0;
      return [...this.branchOrder]
        .reverse()
        .filter((sha) => Date.parse(this.commits.get(sha)!.date!) >= since)
        .slice(0, options.max)
        .map((sha) => this.summary(sha));
    }),
    getCommit: vi.fn(async (_ref: RepositoryRef, sha: string): Promise<CommitDetail> => ({ ...this.summary(sha), files: this.diff(sha) }))
  } satisfies GithubApi;
}
