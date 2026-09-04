import { apiFetch, throwIfNotOk } from "./api-client";

export interface PlanSummary {
  id: string;
  key: string;
  name: string;
  basePricePaise: number;
  tokenPricePaise: number;
  totalPricePaise: number;
  tokenAllowance: number;
  currency: string;
}

export interface SubscriptionSummary {
  status: "trialing" | "inactive" | "active" | "past_due" | "cancelled";
  planId: string | null;
  planKey: string | null;
  planName: string | null;
  byomDiscount: boolean;
  trialEndsAt: string | null;
  tokenAllowance: number;
  tokenAllowanceUsed: number;
  creditBalanceCents: number;
  currency: string | null;
  razorpaySubscriptionId: string | null;
}

export interface UsagePoint {
  date: string;
  inputTokens: number;
  outputTokens: number;
  costPaise: number;
}

export interface CreditTopUpResult {
  orderId: string;
  amountPaise: number;
  currency: string;
}

export const billingKeys = {
  plans: ["plans"] as const,
  subscription: (orgId: string) => ["orgs", orgId, "billing"] as const,
  usage: (orgId: string, from: string, to: string) => ["orgs", orgId, "billing", "usage", from, to] as const,
};

export async function getPlans(): Promise<PlanSummary[]> {
  const res = await apiFetch("/api/v1/plans");
  await throwIfNotOk(res);
  const body = (await res.json()) as { data: PlanSummary[] };
  return body.data;
}

export async function getSubscription(orgId: string): Promise<SubscriptionSummary> {
  const res = await apiFetch(`/api/v1/orgs/${orgId}/billing`);
  await throwIfNotOk(res);
  const body = (await res.json()) as { data: SubscriptionSummary };
  return body.data;
}

export async function startTrial(orgId: string, input: { planId: string; byomDiscount?: boolean }): Promise<SubscriptionSummary> {
  const res = await apiFetch(`/api/v1/orgs/${orgId}/billing/trial`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  await throwIfNotOk(res);
  const body = (await res.json()) as { data: SubscriptionSummary };
  return body.data;
}

export async function changePlan(orgId: string, input: { planId: string; byomDiscount?: boolean }): Promise<SubscriptionSummary> {
  const res = await apiFetch(`/api/v1/orgs/${orgId}/billing/plan`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  await throwIfNotOk(res);
  const body = (await res.json()) as { data: SubscriptionSummary };
  return body.data;
}

export async function createCreditTopUp(orgId: string, amountPaise: number): Promise<CreditTopUpResult> {
  const res = await apiFetch(`/api/v1/orgs/${orgId}/billing/credits`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ amountPaise }),
  });
  await throwIfNotOk(res);
  const body = (await res.json()) as { data: CreditTopUpResult };
  return body.data;
}

export async function getUsage(orgId: string, from: Date, to: Date): Promise<UsagePoint[]> {
  const params = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() });
  const res = await apiFetch(`/api/v1/orgs/${orgId}/billing/usage?${params.toString()}`);
  await throwIfNotOk(res);
  const body = (await res.json()) as { data: UsagePoint[] };
  return body.data;
}

// Verifies a completed credit top-up's Checkout signature AND credits the
// org's wallet synchronously (apps/api/src/billing/billing.controller.ts's
// confirmCreditTopUp) — not the generic payments/razorpay/verify route,
// which only checks the signature and has no org context to credit
// against. The webhook (payments/razorpay/callback) applies the same
// credit idempotently as a backstop, not the primary path.
export async function confirmCreditTopUp(
  orgId: string,
  input: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string },
): Promise<{ success: boolean }> {
  const res = await apiFetch(`/api/v1/orgs/${orgId}/billing/credits/confirm`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  await throwIfNotOk(res);
  const body = (await res.json()) as { data: { success: boolean } };
  return body.data;
}
