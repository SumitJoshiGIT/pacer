import type { Pool } from "pg";
import { decrypt } from "../crypto/encryption.js";
import type { ProviderConfig } from "./provider.js";

interface InstanceRow {
  provider: string;
  model: string | null;
  api_key_encrypted: string | null;
  base_url: string | null;
}

/**
 * The worker-callable counterpart to apps/api's LlmConfigService.resolveForProject
 * — same extraction reasoning as checkQuota/recordUsage in ../billing/meter-usage.ts:
 * apps/worker has no NestJS DI container, so it can't inject LlmConfigService,
 * and it's pure ESM so it can call this directly (no CJS/ESM DI-seam needed,
 * unlike apps/api's own callers).
 *
 * Deliberately default-only, with no per-user access check: non-interactive
 * call sites (the Slack bot) have no authenticated app-user session to
 * resolve roles against. A project's default instance was only ever set by
 * an org admin who already had to grant it to at least one role in that
 * project (LlmConfigService.setProjectDefault enforces this) — that's
 * treated as pre-authorization for non-interactive use, the same way the
 * web chat path treats its own project default.
 *
 * Returns undefined (not throws) whenever there's no usable default —
 * project not found, no default set, or the instance was since deleted —
 * so callers fall through to the platform's own env-based default exactly
 * as if BYOM had never been configured.
 */
export async function resolveDefaultProjectInstance(pool: Pool, projectId: string): Promise<ProviderConfig | undefined> {
  const result = await pool.query<InstanceRow>(
    `SELECT c.provider, c.model, c.api_key_encrypted, c.base_url
       FROM projects p
       JOIN llm_provider_configs c ON c.id = p.default_llm_instance_id
      WHERE p.id = $1`,
    [projectId]
  );
  const row = result.rows[0];
  if (!row) {
    return undefined;
  }

  return {
    provider: row.provider as ProviderConfig["provider"],
    model: row.model ?? undefined,
    baseUrl: row.base_url ?? undefined,
    apiKey: row.api_key_encrypted ? decrypt(row.api_key_encrypted) : undefined
  };
}
