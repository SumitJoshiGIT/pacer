export const GITHUB_API = "https://api.github.com";

const REQUEST_TIMEOUT_MS = 30_000;
const LOW_RATE_LIMIT_WARNING = 100;
const DEFAULT_RATE_LIMIT_WAIT_MS = 60_000;

/**
 * Every non-2xx GitHub response. `retryAfterMs` is set only for rate limiting,
 * so callers can wait instead of treating it as a failed job or, worse, as a
 * file that doesn't exist.
 */
export class GithubApiError extends Error {
  constructor(
    readonly status: number,
    readonly url: string,
    message: string,
    readonly retryAfterMs: number | null = null
  ) {
    super(`GitHub API request failed: ${status} ${url} — ${message}`);
    this.name = "GithubApiError";
  }

  get isRateLimited(): boolean {
    return this.retryAfterMs !== null;
  }
}

/**
 * GitHub signals both primary and secondary limits with 403 or 429: primary
 * via x-ratelimit-remaining: 0 and x-ratelimit-reset, secondary via
 * retry-after. A plain 403 (no access) carries neither.
 */
function rateLimitWaitMs(res: Response, now: number): number | null {
  if (res.status !== 403 && res.status !== 429) return null;

  const retryAfter = res.headers.get("retry-after");
  if (retryAfter !== null && Number.isFinite(Number(retryAfter))) {
    return Number(retryAfter) * 1000;
  }
  if (res.headers.get("x-ratelimit-remaining") === "0") {
    const reset = Number(res.headers.get("x-ratelimit-reset"));
    return Number.isFinite(reset) && reset > 0 ? Math.max(reset * 1000 - now, 0) : DEFAULT_RATE_LIMIT_WAIT_MS;
  }
  return res.status === 429 ? DEFAULT_RATE_LIMIT_WAIT_MS : null;
}

function warnWhenLow(res: Response): void {
  const remaining = res.headers.get("x-ratelimit-remaining");
  if (remaining !== null && Number(remaining) < LOW_RATE_LIMIT_WARNING) {
    console.warn("[shared][github] rate limit running low", { remaining });
  }
}

/** Authenticated GET. Resolves only on 2xx; everything else is a GithubApiError. */
export async function githubRequest(url: string, token: string, timeoutMs = REQUEST_TIMEOUT_MS): Promise<Response> {
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(timeoutMs)
  });
  warnWhenLow(res);
  if (!res.ok) {
    throw new GithubApiError(res.status, url, await res.text(), rateLimitWaitMs(res, Date.now()));
  }
  return res;
}
