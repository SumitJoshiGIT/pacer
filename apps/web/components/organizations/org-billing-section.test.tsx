import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createQueryWrapper } from "@/test-utils/react-query";
import type { PlanSummary, SubscriptionSummary } from "@/lib/billing-api";

const { getPlans, getSubscription, getUsage, startTrial, changePlan, createCreditTopUp, confirmCreditTopUp } = vi.hoisted(() => ({
  getPlans: vi.fn(),
  getSubscription: vi.fn(),
  getUsage: vi.fn(),
  startTrial: vi.fn(),
  changePlan: vi.fn(),
  createCreditTopUp: vi.fn(),
  confirmCreditTopUp: vi.fn(),
}));
vi.mock("@/lib/billing-api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/billing-api")>("@/lib/billing-api");
  return { ...actual, getPlans, getSubscription, getUsage, startTrial, changePlan, createCreditTopUp, confirmCreditTopUp };
});

const { getMyOrgPermissions } = vi.hoisted(() => ({ getMyOrgPermissions: vi.fn() }));
vi.mock("@/lib/orgs-api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/orgs-api")>("@/lib/orgs-api");
  return { ...actual, getMyOrgPermissions };
});

const { razorpayOpen } = vi.hoisted(() => ({ razorpayOpen: vi.fn() }));
vi.mock("@/lib/use-razorpay-checkout", () => ({ useRazorpayCheckout: () => ({ open: razorpayOpen }) }));

import { OrgBillingSection } from "./org-billing-section";

const plans: PlanSummary[] = [
  { id: "plan-starter", key: "starter", name: "Starter", basePricePaise: 234900, tokenPricePaise: 15000, totalPricePaise: 249900, tokenAllowance: 2000000, currency: "INR" },
  { id: "plan-growth", key: "growth", name: "Growth", basePricePaise: 609900, tokenPricePaise: 40000, totalPricePaise: 649900, tokenAllowance: 6000000, currency: "INR" },
];

const noSubscription: SubscriptionSummary = {
  status: "inactive",
  planId: null,
  planKey: null,
  planName: null,
  byomDiscount: false,
  trialEndsAt: null,
  tokenAllowance: 0,
  tokenAllowanceUsed: 0,
  creditBalanceCents: 0,
  currency: null,
  razorpaySubscriptionId: null,
};

const activeSubscription: SubscriptionSummary = {
  status: "active",
  planId: "plan-starter",
  planKey: "starter",
  planName: "Starter",
  byomDiscount: false,
  trialEndsAt: null,
  tokenAllowance: 2000000,
  tokenAllowanceUsed: 500000,
  creditBalanceCents: 10000,
  currency: "INR",
  razorpaySubscriptionId: "sub_1",
};

function renderSection() {
  return render(<OrgBillingSection orgId="org-1" />, { wrapper: createQueryWrapper() });
}

describe("OrgBillingSection", () => {
  beforeEach(() => {
    getPlans.mockReset();
    getSubscription.mockReset();
    getUsage.mockReset();
    startTrial.mockReset();
    changePlan.mockReset();
    createCreditTopUp.mockReset();
    confirmCreditTopUp.mockReset();
    getMyOrgPermissions.mockReset();
    razorpayOpen.mockReset();

    getPlans.mockResolvedValue(plans);
    getUsage.mockResolvedValue([]);
  });

  it("shows 'No plan selected' and no manage actions when the caller lacks org:billing:manage", async () => {
    getMyOrgPermissions.mockResolvedValue(["org:billing:read"]);
    getSubscription.mockResolvedValue(noSubscription);
    renderSection();

    expect(await screen.findByText(/no plan selected/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /choose a plan/i })).not.toBeInTheDocument();
  });

  it("shows 'Choose a plan' when the caller can manage billing and no subscription exists", async () => {
    getMyOrgPermissions.mockResolvedValue(["org:billing:manage"]);
    getSubscription.mockResolvedValue(noSubscription);
    renderSection();

    expect(await screen.findByRole("button", { name: /choose a plan/i })).toBeInTheDocument();
  });

  it("shows the active plan, status chip, and token usage progress", async () => {
    getMyOrgPermissions.mockResolvedValue(["org:billing:manage"]);
    getSubscription.mockResolvedValue(activeSubscription);
    renderSection();

    expect(await screen.findByText("Starter")).toBeInTheDocument();
    expect(screen.getByText("Active")).toBeInTheDocument();
    expect(screen.getByText(/500K \/ 2\.0M/)).toBeInTheDocument();
  });

  it("shows the credit balance formatted as currency", async () => {
    getMyOrgPermissions.mockResolvedValue(["org:billing:manage"]);
    getSubscription.mockResolvedValue(activeSubscription);
    renderSection();

    expect(await screen.findByText(/Balance: ₹100/)).toBeInTheDocument();
  });

  it("opens the plan picker, selects a tier, and starts a trial", async () => {
    getMyOrgPermissions.mockResolvedValue(["org:billing:manage"]);
    getSubscription.mockResolvedValue(noSubscription);
    startTrial.mockResolvedValue({ ...activeSubscription, status: "trialing", razorpaySubscriptionId: null });
    const user = userEvent.setup();
    renderSection();

    await user.click(await screen.findByRole("button", { name: /choose a plan/i }));
    await user.click(await screen.findByText("Starter"));
    await user.click(screen.getByRole("button", { name: /^continue$/i }));

    await waitFor(() => expect(startTrial).toHaveBeenCalledWith("org-1", { planId: "plan-starter", byomDiscount: false }));
  });

  it("disables plan selection while a trial is already active", async () => {
    getMyOrgPermissions.mockResolvedValue(["org:billing:manage"]);
    getSubscription.mockResolvedValue({ ...activeSubscription, status: "trialing", trialEndsAt: "2099-01-01T00:00:00.000Z" });
    const user = userEvent.setup();
    renderSection();

    await user.click(await screen.findByRole("button", { name: /change plan/i }));

    const growthOption = await screen.findByText("Growth");
    expect(growthOption.closest("button")).toBeDisabled();
  });

  it("purchases credits via Razorpay Checkout and verifies the payment", async () => {
    getMyOrgPermissions.mockResolvedValue(["org:billing:manage"]);
    getSubscription.mockResolvedValue(activeSubscription);
    createCreditTopUp.mockResolvedValue({ orderId: "order_1", amountPaise: 50000, currency: "INR" });
    razorpayOpen.mockResolvedValue({ razorpay_order_id: "order_1", razorpay_payment_id: "pay_1", razorpay_signature: "sig_1" });
    confirmCreditTopUp.mockResolvedValue({ success: true });
    const user = userEvent.setup();
    renderSection();

    await user.click(await screen.findByRole("button", { name: "₹500" }));

    await waitFor(() => expect(createCreditTopUp).toHaveBeenCalledWith("org-1", 50000));
    expect(razorpayOpen).toHaveBeenCalledWith({ mode: "order", orderId: "order_1", amount: 50000, currency: "INR" });
    await waitFor(() =>
      expect(confirmCreditTopUp).toHaveBeenCalledWith("org-1", {
        razorpay_order_id: "order_1",
        razorpay_payment_id: "pay_1",
        razorpay_signature: "sig_1",
      }),
    );
  });

  it("shows an empty state for the usage chart when there is no usage yet", async () => {
    getMyOrgPermissions.mockResolvedValue(["org:billing:manage"]);
    getSubscription.mockResolvedValue(activeSubscription);
    getUsage.mockResolvedValue([]);
    renderSection();

    expect(await screen.findByText(/no token usage recorded yet/i)).toBeInTheDocument();
  });
});
