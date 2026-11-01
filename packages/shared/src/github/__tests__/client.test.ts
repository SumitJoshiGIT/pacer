import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../app-auth.js", () => ({
  getInstallationToken: vi.fn().mockResolvedValue("installation-token")
}));

function jsonResponse(body: unknown, headers: Record<string, string> = {}) {
  return {
    ok: true,
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
    json: async () => body
  };
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe("getPullRequestChangedFiles", () => {
  it("hits the PR-files endpoint and maps fields", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse([{ filename: "b.ts", status: "added", additions: 10, deletions: 0, changes: 10, sha: "sha-b" }])
    );
    vi.stubGlobal("fetch", fetchMock);

    const { getPullRequestChangedFiles } = await import("../client.js");
    const files = await getPullRequestChangedFiles(1, "acme", "widgets", 7);

    expect(fetchMock.mock.calls[0][0]).toBe("https://api.github.com/repos/acme/widgets/pulls/7/files?page=1&per_page=100");
    expect(files).toEqual([{ path: "b.ts", status: "added", additions: 10, deletions: 0, changes: 10, blobSha: "sha-b" }]);
  });
});
