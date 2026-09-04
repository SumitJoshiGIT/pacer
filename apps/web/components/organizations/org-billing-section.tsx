"use client";

import { useMemo, useState } from "react";
import { CreditCard, RotateCcw } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer } from "recharts";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Checkbox } from "@/components/ui/checkbox";
import { StatusChip, type Status } from "@/components/status-chip";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { ApiError } from "@/lib/api-client";
import { useOrgPermissions } from "@/lib/use-org-permissions";
import { useRazorpayCheckout } from "@/lib/use-razorpay-checkout";
import {
  billingKeys,
  getPlans,
  getSubscription,
  startTrial,
  changePlan,
  createCreditTopUp,
  getUsage,
  confirmCreditTopUp,
  type PlanSummary,
  type SubscriptionSummary,
} from "@/lib/billing-api";

function toErrorMessage(err: unknown): string {
  return err instanceof ApiError ? err.message : "Something went wrong.";
}

function formatMoney(paise: number, currency: string | null): string {
  const symbol = currency === "INR" ? "₹" : currency ? `${currency} ` : "";
  return `${symbol}${(paise / 100).toLocaleString()}`;
}

function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(0)}K`;
  return String(tokens);
}

const STATUS_CHIP: Record<string, { status: Status; label: string }> = {
  trialing: { status: "warning", label: "Trial" },
  active: { status: "success", label: "Active" },
  past_due: { status: "warning", label: "Past due" },
  cancelled: { status: "neutral", label: "Cancelled" },
  inactive: { status: "neutral", label: "No plan" },
};

const CREDIT_PRESETS_PAISE = [50000, 100000, 250000, 500000]; // ₹500 / ₹1,000 / ₹2,500 / ₹5,000

/**
 * Org-scoped billing — plan/subscription management, pay-as-you-go
 * credits, and token usage tracking. Same shape as OrgLlmConfigSection
 * (own queries/mutations, useOrgPermissions gating), rendered as its own
 * tab in org-detail-section.tsx rather than a Settings-tab card, since its
 * content (plan card + usage chart + credit wallet) is substantial enough
 * to warrant a dedicated tab, matching the Roles tab's precedent.
 */
export function OrgBillingSection({ orgId }: { orgId: string }) {
  const queryClient = useQueryClient();
  const permissions = useOrgPermissions(orgId);
  const canManage = permissions.has("org:billing:manage");
  const razorpay = useRazorpayCheckout();

  const [error, setError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [customCreditPaise, setCustomCreditPaise] = useState("");

  const subscriptionQuery = useQuery({ queryKey: billingKeys.subscription(orgId), queryFn: () => getSubscription(orgId) });
  const plansQuery = useQuery({ queryKey: billingKeys.plans, queryFn: getPlans });

  // Computed once per mount, not per render — a fresh `new Date()` on every
  // render would change to.toISOString()'s millisecond component each
  // time, giving the usage query a new queryKey on every render and
  // preventing it from ever settling into a cached, stable state.
  const { from, to } = useMemo(() => {
    const now = new Date();
    return { from: new Date(now.getTime() - 29 * 24 * 60 * 60 * 1000), to: now };
  }, []);
  const usageQuery = useQuery({
    queryKey: billingKeys.usage(orgId, from.toISOString(), to.toISOString()),
    queryFn: () => getUsage(orgId, from, to),
  });

  function invalidateSubscription() {
    return queryClient.invalidateQueries({ queryKey: billingKeys.subscription(orgId) });
  }

  // Opens Checkout in subscription mode to complete the mandate
  // authorization Razorpay requires before a subscription can actually
  // start charging — a best-effort follow-up after startTrial/changePlan
  // already succeeded server-side, so a dismissed/failed Checkout here
  // doesn't undo the subscription row, just leaves it unauthorized until
  // the org retries (the "Complete payment setup" button below).
  async function authorizeSubscription(sub: SubscriptionSummary) {
    if (!sub.razorpaySubscriptionId) return;
    try {
      await razorpay.open({ mode: "subscription", subscriptionId: sub.razorpaySubscriptionId, description: sub.planName ?? undefined });
      await invalidateSubscription();
      toast.success("Payment method authorized");
    } catch (err) {
      toast.error(toErrorMessage(err));
    }
  }

  const startTrialMutation = useMutation({
    mutationFn: (input: { planId: string; byomDiscount: boolean }) => startTrial(orgId, input),
    onSuccess: async (sub) => {
      await invalidateSubscription();
      setPickerOpen(false);
      setError(null);
      await authorizeSubscription(sub);
    },
    onError: (err) => {
      const message = toErrorMessage(err);
      setError(message);
      toast.error(message);
    },
  });

  const changePlanMutation = useMutation({
    mutationFn: (input: { planId: string; byomDiscount: boolean }) => changePlan(orgId, input),
    onSuccess: async (sub) => {
      await invalidateSubscription();
      setPickerOpen(false);
      setError(null);
      await authorizeSubscription(sub);
    },
    onError: (err) => {
      const message = toErrorMessage(err);
      setError(message);
      toast.error(message);
    },
  });

  const creditMutation = useMutation({
    mutationFn: async (amountPaise: number) => {
      const order = await createCreditTopUp(orgId, amountPaise);
      const result = await razorpay.open({ mode: "order", orderId: order.orderId, amount: order.amountPaise, currency: order.currency });
      if (!result.razorpay_order_id) {
        throw new Error("Checkout did not return an order id");
      }
      await confirmCreditTopUp(orgId, {
        razorpay_order_id: result.razorpay_order_id,
        razorpay_payment_id: result.razorpay_payment_id,
        razorpay_signature: result.razorpay_signature,
      });
    },
    onSuccess: async () => {
      await invalidateSubscription();
      setCustomCreditPaise("");
      toast.success("Credits added");
    },
    onError: (err) => {
      const message = toErrorMessage(err);
      setError(message);
      toast.error(message);
    },
  });

  const subscription = subscriptionQuery.data;
  const plans = plansQuery.data ?? [];
  const chip = subscription ? STATUS_CHIP[subscription.status] ?? STATUS_CHIP.inactive : STATUS_CHIP.inactive;
  const hasPlan = Boolean(subscription?.planId);
  const isPending = startTrialMutation.isPending || changePlanMutation.isPending;

  const usagePercent =
    subscription && subscription.tokenAllowance > 0
      ? Math.min(100, Math.round((subscription.tokenAllowanceUsed / subscription.tokenAllowance) * 100))
      : 0;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Billing</CardTitle>
        <CardDescription>Manage this organization&apos;s plan, pay-as-you-go credits, and token usage.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {subscriptionQuery.isLoading || permissions.isLoading ? (
          <div className="h-40 w-full animate-pulse rounded bg-muted" />
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border px-4 py-3">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium">{subscription?.planName ?? "No plan selected"}</span>
                  <StatusChip status={chip.status} label={chip.label} />
                  {subscription?.byomDiscount && <StatusChip status="neutral" label="BYOM discount" />}
                </div>
                {subscription?.status === "trialing" && subscription.trialEndsAt && (
                  <p className="text-xs text-muted-foreground">
                    Trial ends {new Date(subscription.trialEndsAt).toLocaleDateString()}
                  </p>
                )}
              </div>
              {canManage && (
                <div className="flex items-center gap-2">
                  {subscription?.razorpaySubscriptionId === null && hasPlan && (
                    <Button size="sm" variant="outline" onClick={() => subscription && authorizeSubscription(subscription)}>
                      Complete payment setup
                    </Button>
                  )}
                  <Button size="sm" onClick={() => setPickerOpen(true)}>
                    {hasPlan ? "Change plan" : "Choose a plan"}
                  </Button>
                </div>
              )}
            </div>

            {hasPlan && (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-sm">
                  <span className="text-muted-foreground">Token usage this period</span>
                  <span className="font-medium tabular-nums">
                    {formatTokens(subscription!.tokenAllowanceUsed)} / {subscription!.tokenAllowance > 0 ? formatTokens(subscription!.tokenAllowance) : "0"}
                  </span>
                </div>
                <Progress value={usagePercent} />
              </div>
            )}

            <div className="space-y-2">
              <p className="text-sm font-medium">Usage, last 30 days</p>
              {usageQuery.isLoading ? (
                <div className="h-40 w-full animate-pulse rounded bg-muted" />
              ) : (usageQuery.data ?? []).length === 0 ? (
                <p className="rounded-md border border-border py-10 text-center text-sm text-muted-foreground">No token usage recorded yet.</p>
              ) : (
                <div className="h-40 w-full overflow-x-auto">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={usageQuery.data} margin={{ left: 0, right: 8, top: 8, bottom: 0 }}>
                      <XAxis dataKey="date" tick={{ fontSize: 11 }} tickFormatter={(d: string) => d.slice(5)} />
                      <YAxis tick={{ fontSize: 11 }} tickFormatter={(v: number) => formatTokens(v)} width={40} />
                      <Tooltip
                        formatter={(value) => formatTokens(Number(value))}
                        contentStyle={{ background: "var(--popover)", border: "1px solid var(--border)", borderRadius: 8, fontSize: 12 }}
                      />
                      <Area
                        type="monotone"
                        dataKey={(point: { inputTokens: number; outputTokens: number }) => point.inputTokens + point.outputTokens}
                        name="Tokens"
                        stroke="var(--primary)"
                        fill="var(--primary)"
                        fillOpacity={0.15}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            <div className="space-y-2 border-t border-border pt-4">
              <div className="flex items-center justify-between">
                <p className="text-sm font-medium">Pay-as-you-go credits</p>
                <span className="text-sm tabular-nums text-muted-foreground">
                  Balance: {formatMoney(subscription?.creditBalanceCents ?? 0, subscription?.currency ?? "INR")}
                </span>
              </div>
              {canManage && (
                <div className="flex flex-wrap items-center gap-2">
                  {CREDIT_PRESETS_PAISE.map((amount) => (
                    <Button key={amount} variant="outline" size="sm" disabled={creditMutation.isPending} onClick={() => creditMutation.mutate(amount)}>
                      <CreditCard className="size-3.5" />
                      {formatMoney(amount, "INR")}
                    </Button>
                  ))}
                  <div className="flex items-center gap-1.5">
                    <Input
                      value={customCreditPaise}
                      onChange={(e) => setCustomCreditPaise(e.target.value.replace(/[^0-9]/g, ""))}
                      placeholder="Custom (₹)"
                      className="h-8 w-28"
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!customCreditPaise || creditMutation.isPending}
                      onClick={() => creditMutation.mutate(Number(customCreditPaise) * 100)}
                    >
                      Add
                    </Button>
                  </div>
                </div>
              )}
            </div>

            {error && <p className="text-sm text-destructive">{error}</p>}
          </>
        )}
      </CardContent>

      <PlanPickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        plans={plans}
        currentPlanId={subscription?.planId ?? null}
        isTrialing={subscription?.status === "trialing"}
        isPending={isPending}
        onSelect={(planId, byomDiscount) => {
          if (hasPlan) {
            changePlanMutation.mutate({ planId, byomDiscount });
          } else {
            startTrialMutation.mutate({ planId, byomDiscount });
          }
        }}
      />
    </Card>
  );
}

function PlanPickerDialog({
  open,
  onOpenChange,
  plans,
  currentPlanId,
  isTrialing,
  isPending,
  onSelect,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  plans: PlanSummary[];
  currentPlanId: string | null;
  isTrialing: boolean;
  isPending: boolean;
  onSelect: (planId: string, byomDiscount: boolean) => void;
}) {
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [byomDiscount, setByomDiscount] = useState(false);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{currentPlanId ? "Change plan" : "Choose a plan"}</DialogTitle>
          <DialogDescription>
            {currentPlanId ? "Switching plans replaces your current subscription." : "Includes a 1-week free trial. Cancel anytime."}
            {isTrialing && " Plan changes are disabled while a trial is active — wait for it to convert first."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2">
          {plans.map((plan) => {
            const price = byomDiscount ? plan.basePricePaise : plan.totalPricePaise;
            const selected = selectedPlanId === plan.id;
            return (
              <button
                key={plan.id}
                type="button"
                disabled={isTrialing}
                onClick={() => setSelectedPlanId(plan.id)}
                className={`w-full rounded-md border px-4 py-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                  selected ? "border-primary bg-accent" : "border-border hover:bg-accent"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">
                    {plan.name} {plan.id === currentPlanId && "(current)"}
                  </span>
                  <span className="text-sm font-semibold tabular-nums">{formatMoney(price, plan.currency)}/mo</span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {byomDiscount ? "No bundled tokens — bring your own model" : `${formatTokens(plan.tokenAllowance)} tokens included`}
                </p>
              </button>
            );
          })}
        </div>

        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={byomDiscount} onCheckedChange={(checked) => setByomDiscount(checked === true)} />
          I&apos;m using my own LLM API key (BYOM) — discount the bundled tokens from the price
        </label>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!selectedPlanId || isPending || isTrialing} onClick={() => selectedPlanId && onSelect(selectedPlanId, byomDiscount)}>
            {isPending ? "Saving..." : "Continue"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
