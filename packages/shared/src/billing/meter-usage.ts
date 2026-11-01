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
 * Lazily ends a trial whose window has passed, the same check-on-read idiom
 * as RoleService.ensureSystemRolesSeeded, with no cron job. An ended trial
 * becomes 'past_due', not 'active': only Razorpay confirming payment makes a
 * subscription active, through subscription.activated or subscription.charged.
 * Exported so apps/api's BillingService shares this rather than duplicating
 * the "is the trial actually over" check.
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
    await pool.query(`UPDATE subscriptions SET status = 'past_due', updated_at = now() WHERE org_id = $1 AND status = 'trialing'`, [
      orgId
    ]);
    status = "past_due";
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
 * Decides whether a call may spend platform LLM tokens. A call on the org's
 * own key spends none, so it's always allowed: pass `usesOwnKey` once the
 * instance has been resolved and access-checked, because an unverified id from
 * a request must not skip billing. Otherwise the project's default is checked.
 *
 * Prepaid credit always counts. Beyond that a call needs a subscription that's
 * trialing or active, with allowance left. BILLING_ENFORCEMENT=off lifts all
 * of this for local development.
 */
export async function checkQuota(pool: Pool, projectId: string, usesOwnKey = false): Promise<QuotaCheckResult> {
  if (process.env.BILLING_ENFORCEMENT === "off" || usesOwnKey) {
    return { allowed: true };
  }

  const project = await pool.query<{ org_id: string; default_llm_instance_id: string | null }>(
    `SELECT org_id, default_llm_instance_id FROM projects WHERE id = $1`,
    [projectId]
  );
  const row = project.rows[0];
  if (!row || row.default_llm_instance_id) {
    return { allowed: true };
  }

  const state = await loadBillingState(pool, row.org_id);
  if (state && state.creditBalanceCents > 0) {
    return { allowed: true };
  }
  if (!state?.planId) {
    return { allowed: false, reason: "Start a trial or choose a plan to use AI features" };
  }
  if (state.status !== "trialing" && state.status !== "active") {
    return { allowed: false, reason: "This organization's subscription isn't active" };
  }

  const effectiveAllowance = state.byomDiscount ? 0 : state.tokenAllowance;
  if (effectiveAllowance - state.tokenAllowanceUsed > 0) {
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
