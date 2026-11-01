import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../app-auth.js", () => ({ getInstallationToken: vi.fn().mockResolvedValue("token") }));

const { GithubApiError } = await import("../http.js");
const { compareCommits, getBranchHead, getCommit, getRepositoryTree, listCommits } = await import("../repository-api.js");
const { getFileContent } = await import("../client.js");

const ref = { installationId: 1, owner: "acme", repo: "widgets" };
const fetchMock = vi.fn();

function json(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), { status: 200, ...init });
}

function commit(sha: string, parents = 1) {
  return { sha, commit: { author: { name: "Ada", email: "ada@x.io", date: "2026-01-01T00:00:00Z" } }, parents: Array(parents).fill({}) };
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("rate limit detection", () => {
  it("reads a secondary limit from retry-after", async () => {
    fetchMock.mockResolvedValue(new Response("slow down", { status: 403, headers: { "retry-after": "30" } }));
    const err = await getBranchHead(ref, "main").catch((e) => e);
    expect(err).toBeInstanceOf(GithubApiError);
    expect(err.retryAfterMs).toBe(30_000);
  });

  it("reads a primary limit from the reset header", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    fetchMock.mockResolvedValue(new Response("limit", { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1060" } }));
    const err = await getBranchHead(ref, "main").catch((e) => e);
    expect(err.retryAfterMs).toBe(60_000);
    vi.restoreAllMocks();
  });

  it("does not mistake a permissions 403 for a rate limit", async () => {
    fetchMock.mockResolvedValue(new Response("forbidden", { status: 403 }));
    const err = await getBranchHead(ref, "main").catch((e) => e);
    expect(err.isRateLimited).toBe(false);
  });

  it("makes getFileContent throw on a rate limit instead of reporting no content", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 429 }));
    await expect(getFileContent(1, "acme", "widgets", "blob")).rejects.toBeInstanceOf(GithubApiError);
  });

  it("still treats an oversized blob as no content", async () => {
    fetchMock.mockResolvedValue(new Response("too big", { status: 422 }));
    await expect(getFileContent(1, "acme", "widgets", "blob")).resolves.toBeNull();
  });
});

describe("rate limit warning", () => {
  it("logs when the budget runs low", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    fetchMock.mockResolvedValue(json({ object: { sha: "abc" } }, { headers: { "x-ratelimit-remaining": "42" } }));
    await getBranchHead(ref, "main");
    expect(warn).toHaveBeenCalledWith("[shared][github] rate limit running low", { remaining: "42" });
    warn.mockRestore();
  });
});

describe("getBranchHead", () => {
  it("returns the sha", async () => {
    fetchMock.mockResolvedValue(json({ object: { sha: "abc" } }));
    await expect(getBranchHead(ref, "release/1.0")).resolves.toBe("abc");
    expect(fetchMock.mock.calls[0][0]).toContain("/git/ref/heads/release/1.0");
  });

  it.each([404, 409])("returns null for %i (missing branch or empty repo)", async (status) => {
    fetchMock.mockResolvedValue(new Response("", { status }));
    await expect(getBranchHead(ref, "main")).resolves.toBeNull();
  });
});

describe("getRepositoryTree", () => {
  it("keeps blobs and skips directories and submodules", async () => {
    fetchMock.mockResolvedValue(
      json({
        truncated: false,
        tree: [
          { path: "src", type: "tree", sha: "t" },
          { path: "src/a.ts", type: "blob", sha: "b1", size: 10 },
          { path: "vendor/lib", type: "commit", sha: "c" }
        ]
      })
    );
    await expect(getRepositoryTree(ref, "head")).resolves.toEqual([{ path: "src/a.ts", blobSha: "b1", size: 10 }]);
  });

  it("walks directories when the recursive listing is truncated", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("recursive=1")) return json({ truncated: true, tree: [{ path: "partial.ts", type: "blob", sha: "x" }] });
      if (url.endsWith("/git/trees/head")) {
        return json({ tree: [{ path: "root.ts", type: "blob", sha: "b1", size: 1 }, { path: "src", type: "tree", sha: "sub" }] });
      }
      return json({ tree: [{ path: "deep.ts", type: "blob", sha: "b2", size: 2 }] });
    });
    const blobs = await getRepositoryTree(ref, "head");
    expect(blobs.map((b) => b.path)).toEqual(["root.ts", "src/deep.ts"]);
  });
});

describe("listCommits", () => {
  it("pages until a short page and honours the cap", async () => {
    const full = Array.from({ length: 100 }, (_, i) => commit(`c${i}`));
    fetchMock.mockResolvedValueOnce(json(full)).mockResolvedValueOnce(json([commit("last")]));
    expect(await listCommits(ref, "head", { max: 1000 })).toHaveLength(101);

    fetchMock.mockResolvedValueOnce(json(full));
    expect(await listCommits(ref, "head", { max: 50 })).toHaveLength(50);
  });

  it("flags merge commits", async () => {
    fetchMock.mockResolvedValue(json([commit("m", 2)]));
    const [only] = await listCommits(ref, "head", { max: 10 });
    expect(only.isMerge).toBe(true);
  });
});

describe("getCommit", () => {
  it("collects files across pages", async () => {
    const page = Array.from({ length: 100 }, (_, i) => ({ filename: `f${i}`, status: "modified", additions: 1, deletions: 0, changes: 1, sha: "s" }));
    fetchMock
      .mockResolvedValueOnce(json({ ...commit("c"), files: page }))
      .mockResolvedValueOnce(json({ ...commit("c"), files: [{ ...page[0], filename: "tail", previous_filename: "old" }] }));
    const detail = await getCommit(ref, "c");
    expect(detail.files).toHaveLength(101);
    expect(detail.files[100].previousPath).toBe("old");
    expect(detail.authorEmail).toBe("ada@x.io");
  });
});

describe("compareCommits", () => {
  it("returns the commits of a linear gap", async () => {
    fetchMock.mockResolvedValue(json({ status: "ahead", commits: [commit("a"), commit("b")] }));
    const gap = await compareCommits(ref, "base", "head", 100);
    expect(gap.linear).toBe(true);
    expect(gap.commits.map((c) => c.sha)).toEqual(["a", "b"]);
  });

  it.each(["diverged", "behind"])("reports a %s history as non-linear", async (status) => {
    fetchMock.mockResolvedValue(json({ status, commits: [commit("a")] }));
    await expect(compareCommits(ref, "base", "head", 100)).resolves.toEqual({ linear: false, commits: [] });
  });

  it("reports a base that no longer exists as non-linear", async () => {
    fetchMock.mockResolvedValue(new Response("not found", { status: 404 }));
    await expect(compareCommits(ref, "gone", "head", 100)).resolves.toEqual({ linear: false, commits: [] });
  });

  it("propagates rate limits", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 429 }));
    await expect(compareCommits(ref, "base", "head", 100)).rejects.toMatchObject({ isRateLimited: true });
  });
});
