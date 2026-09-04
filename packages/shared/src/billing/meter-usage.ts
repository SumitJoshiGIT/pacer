import type { Pool } from "pg";

export interface QuotaCheckResult {
  allowed: boolean;
  reason?: string;
}

export interface RecordUsageInput {
  projectId: string;
  provider: string;
  inputTokens: number;
  outputTokens: number;
}

export interface BillingState {
  status: string;
  trialEndsAt: string | null;
  byomDiscount: boolean;
  tokenAllowanceUsed: number;
  creditBalanceCents: number;
  planId: string | null;
  tokenAllowance: number;
  tokenPricePaise: number;
  razorpaySubscriptionId: string | null;
}

interface BillingStateRow {
  status: string;
  trial_ends_at: string | null;
  byom_discount: boolean;
  token_allowance_used: string;
  credit_balance_cents: string;
  plan_id: string | null;
  token_allowance: string | null;
  token_price_paise: string | null;
  razorpay_subscription_id: string | null;
}

async function resolveOrgId(pool: Pool, projectId: string): Promise<string | undefined> {
  const result = await pool.query<{ org_id: string }>(`SELECT org_id FROM projects WHERE id = $1`, [projectId]);
  return result.rows[0]?.org_id;
}

/**
 * Lazily flips a subscription from 'trialing' to 'active' once its trial
 * window has passed — Pacer's own trial_ends_at is the real gate, not
 * Razorpay's exact trial-period semantics (unverified against a live
 * account). Same lazy-check-on-read idiom already used elsewhere in this
 * codebase (RoleService.ensureSystemRolesSeeded, InvitationService.
 * expireStalePending) — no cron job, checked wherever billing state is
 * read. Exported (not just an internal helper) so apps/api's
 * BillingService can reuse the exact same lazy trial-flip logic for
 * GET .../billing, instead of duplicating the "is the trial actually
 * over" check in two places.
 */
export async function loadBillingState(pool: Pool, orgId: string): Promise<BillingState | undefined> {
  const result = await pool.query<BillingStateRow>(
    `SELECT s.status, s.trial_ends_at, s.byom_discount, s.token_allowance_used, s.credit_balance_cents,
            s.plan_id, s.razorpay_subscription_id, p.token_allowance, p.token_price_paise
       FROM subscriptions s
       LEFT JOIN plans p ON p.id = s.plan_id
      WHERE s.org_id = $1`,
    [orgId]
  );
  const row = result.rows[0];
  if (!row) {
    return undefined;
  }

  let status = row.status;
  if (status === "trialing" && row.trial_ends_at && new Date(row.trial_ends_at) <= new Date()) {
    await pool.query(`UPDATE subscriptions SET status = 'active', updated_at = now() WHERE org_id = $1 AND status = 'trialing'`, [
      orgId
    ]);
    status = "active";
  }

  return {
    status,
    trialEndsAt: row.trial_ends_at,
    byomDiscount: row.byom_discount,
    tokenAllowanceUsed: Number(row.token_allowance_used),
    creditBalanceCents: Number(row.credit_balance_cents),
    planId: row.plan_id,
    razorpaySubscriptionId: row.razorpay_subscription_id,
    tokenAllowance: Number(row.token_allowance ?? 0),
    tokenPricePaise: Number(row.token_price_paise ?? 0)
  };
}

/**
 * A plain function taking a Pool, not a NestJS service — apps/worker's
 * Slack-query and docs-generation processors call this directly (no DI
 * container there), same reasoning packages/shared/src/retrieval/
 * retrieve-context.ts already exists for. apps/api's BillingService wraps
 * this with its own injected pool.
 *
 * An org that has never engaged with billing (no subscriptions row, or one
 * exists but no plan has been chosen yet) is unrestricted — this feature
 * doesn't retroactively gate every pre-existing org the moment it ships;
 * enforcement only begins once an org actually starts a trial/picks a plan.
 */
export async function checkQuota(pool: Pool, projectId: string): Promise<QuotaCheckResult> {
  const orgId = await resolveOrgId(pool, projectId);
  if (!orgId) {
    return { allowed: true };
  }

  const state = await loadBillingState(pool, orgId);
  if (!state || !state.planId) {
    return { allowed: true };
  }

  const effectiveAllowance = state.byomDiscount ? 0 : state.tokenAllowance;
  const remainingAllowance = effectiveAllowance - state.tokenAllowanceUsed;
  if (remainingAllowance > 0) {
    return { allowed: true };
  }
  if (state.creditBalanceCents > 0) {
    return { allowed: true };
  }
  return { allowed: false, reason: "Token allowance and credit balance are both exhausted for this billing period" };
}

/**
 * Records a completed synthesis call against the org's allowance or
 * prepaid credit balance. A no-op (not an error) for a project with no
 * org, or an org that's never engaged with billing — mirrors checkQuota's
 * own opt-in gate exactly, so a call that was allowed through never fails
 * to be recorded for a reason unrelated to the call itself.
 */
export async function recordUsage(pool: Pool, input: RecordUsageInput): Promise<void> {
  const orgId = await resolveOrgId(pool, input.projectId);
  if (!orgId) {
    return;
  }

  const state = await loadBillingState(pool, orgId);
  if (!state || !state.planId) {
    return;
  }

  const totalTokens = input.inputTokens + input.outputTokens;
  const costPaise =
    state.tokenAllowance > 0 ? Math.round((totalTokens / state.tokenAllowance) * state.tokenPricePaise) : 0;

  const effectiveAllowance = state.byomDiscount ? 0 : state.tokenAllowance;
  const remainingAllowance = effectiveAllowance - state.tokenAllowanceUsed;
  const billedFrom: "allowance" | "credit" = remainingAllowance > 0 ? "allowance" : "credit";

  if (billedFrom === "allowance") {
    await pool.query(`UPDATE subscriptions SET token_allowance_used = token_allowance_used + $2, updated_at = now() WHERE org_id = $1`, [
      orgId,
      totalTokens
    ]);
  } else {
    await pool.query(`UPDATE subscriptions SET credit_balance_cents = credit_balance_cents - $2, updated_at = now() WHERE org_id = $1`, [
      orgId,
      costPaise
    ]);
  }

  await pool.query(
    `INSERT INTO token_usage_events (org_id, project_id, provider, input_tokens, output_tokens, billed_from, cost_paise)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [orgId, input.projectId, input.provider, input.inputTokens, input.outputTokens, billedFrom, costPaise]
  );
}
