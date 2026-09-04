import type { Orders } from 'razorpay/dist/types/orders';
import type { Subscriptions } from 'razorpay/dist/types/subscriptions';
import type { Plans } from 'razorpay/dist/types/plans';

// Imported from the SDK's own type-definition subpaths rather than derived
// via Awaited<ReturnType<...>> off the class's instance methods — the
// SDK's create() methods are overloaded (a promise-returning form and a
// callback-returning-void form for the same method), and ReturnType<T> on
// an overloaded function type resolves to the LAST overload, which here is
// the void-returning callback form — the wrong one. No package.json
// "exports" restriction blocks these subpaths (confirmed by reading it).
export type RazorpayOrder = Orders.RazorpayOrder;
export type RazorpaySubscription = Subscriptions.RazorpaySubscription;
export type RazorpayPlan = Plans.RazorPayPlans;

export interface CreatePlanParams {
  name: string;
  amountPaise: number;
  currency: string;
}

export interface RazorpayVerifyResult {
  success: boolean;
  paymentId: string;
  orderId: string;
  status?: string;
  message?: string;
}

export interface CreateSubscriptionParams {
  planId: string;
  /** Unix seconds — delays the first authorization charge (e.g. to the end of a trial). Omit to charge immediately. */
  startAt?: number;
  notes?: Record<string, string>;
}
