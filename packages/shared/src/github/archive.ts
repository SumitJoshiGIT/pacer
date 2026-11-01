import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { extract } from "tar-stream";
import { getInstallationToken } from "./app-auth.js";
import { GITHUB_API, githubRequest } from "./http.js";
import type { RepositoryRef } from "./repository-api.js";

const ARCHIVE_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * Reads the wanted files out of a repository tarball: one API request however
 * many files, against one per file through the Blobs API. The archive is
 * streamed and everything else is discarded as it passes, so nothing touches
 * disk and memory is bounded by the files asked for. Entries sit under a
 * single `owner-repo-sha/` directory, which is stripped. Used for transient
 * parsing only; never persisted (Chapter 8).
 */
export async function getArchiveFiles(ref: RepositoryRef, sha: string, wanted: ReadonlySet<string>): Promise<Map<string, string>> {
  const token = await getInstallationToken(ref.installationId);
  const res = await githubRequest(`${GITHUB_API}/repos/${ref.owner}/${ref.repo}/tarball/${sha}`, token, ARCHIVE_TIMEOUT_MS);
  if (!res.body) throw new Error(`GitHub tarball response had no body for ${ref.owner}/${ref.repo}@${sha}`);

  const files = new Map<string, string>();
  const untar = extract();
  untar.on("entry", (header, stream, next) => {
    const path = header.name.slice(header.name.indexOf("/") + 1);
    if (header.type !== "file" || !wanted.has(path)) {
      stream.on("end", next);
      stream.resume();
      return;
    }
    const chunks: Buffer[] = [];
    stream.on("data", (chunk) => chunks.push(chunk as Buffer));
    stream.on("end", () => {
      files.set(path, Buffer.concat(chunks).toString("utf8"));
      next();
    });
  });

  await pipeline(Readable.fromWeb(res.body as WebReadableStream), createGunzip(), untar);
  return files;
}
