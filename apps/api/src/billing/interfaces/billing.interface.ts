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
  status: string;
  planId: string | null;
  planKey: string | null;
  planName: string | null;
  byomDiscount: boolean;
  trialEndsAt: string | null;
  tokenAllowance: number;
  tokenAllowanceUsed: number;
  creditBalanceCents: number;
  currency: string | null;
  /** Frontend opens Razorpay Checkout in subscription mode against this id to complete the mandate authorization step — null until a subscription has actually been created. */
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
