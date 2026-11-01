import { gzipSync } from "node:zlib";
import { pack } from "tar-stream";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../app-auth.js", () => ({ getInstallationToken: vi.fn().mockResolvedValue("token") }));

const { getArchiveFiles } = await import("../archive.js");
const ref = { installationId: 1, owner: "acme", repo: "widgets" };
const PREFIX = "acme-widgets-abc123";

async function tarball(entries: [string, string][]): Promise<Buffer> {
  const archive = pack();
  archive.entry({ name: `${PREFIX}/`, type: "directory" });
  for (const [name, content] of entries) archive.entry({ name: `${PREFIX}/${name}` }, content);
  archive.finalize();
  const chunks: Buffer[] = [];
  for await (const chunk of archive) chunks.push(chunk as Buffer);
  return gzipSync(Buffer.concat(chunks));
}

afterEach(() => vi.unstubAllGlobals());

describe("getArchiveFiles", () => {
  it("returns only the wanted files, with the top directory stripped", async () => {
    const body = await tarball([["src/a.ts", "export const a = 1;"], ["src/b.ts", "ignored"], ["README.md", "ignored"]]);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(new Uint8Array(body))));
    const files = await getArchiveFiles(ref, "abc123", new Set(["src/a.ts"]));
    expect([...files.entries()]).toEqual([["src/a.ts", "export const a = 1;"]]);
  });

  it("handles paths long enough to need extended tar headers", async () => {
    const long = `${"deep/".repeat(40)}file.ts`;
    const body = await tarball([[long, "ok"]]);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(new Uint8Array(body))));
    const files = await getArchiveFiles(ref, "abc123", new Set([long]));
    expect(files.get(long)).toBe("ok");
  });

  it("rejects on a corrupt archive rather than returning partial results", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("not gzip")));
    await expect(getArchiveFiles(ref, "abc123", new Set(["a.ts"]))).rejects.toThrow();
  });

  it("surfaces rate limits", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 429 })));
    await expect(getArchiveFiles(ref, "abc123", new Set(["a.ts"]))).rejects.toMatchObject({ isRateLimited: true });
  });
});
