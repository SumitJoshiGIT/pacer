"use client";

import { useCallback, useRef } from "react";

const CHECKOUT_SCRIPT_SRC = "https://checkout.razorpay.com/v1/checkout.js";

export interface RazorpayCheckoutResult {
  razorpay_order_id?: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
  razorpay_subscription_id?: string;
}

// Two distinct Checkout modes, not one shape — Razorpay's widget takes
// either an order_id+amount+currency (one-off payment, used for credit
// top-ups) or a subscription_id alone (mandate authorization for a
// recurring plan, used for starting a trial / changing plans). Passing
// both or the wrong combination is a real Razorpay-side error, not just a
// style preference, so the union makes the two cases impossible to conflate.
export type RazorpayCheckoutOptions =
  | { mode: "order"; orderId: string; amount: number; currency: string; description?: string }
  | { mode: "subscription"; subscriptionId: string; description?: string };

interface RazorpayInstance {
  open(): void;
}

// Razorpay's Checkout widget is a CDN script, not an npm package — this
// codebase has no existing "load an external script" precedent, so this
// hook owns loading it once (cached on the module, not per-call) and
// wrapping its callback-based API in a promise.
declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => RazorpayInstance;
  }
}

let scriptPromise: Promise<void> | null = null;

function loadCheckoutScript(): Promise<void> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("Razorpay Checkout can only be opened in the browser"));
  }
  if (window.Razorpay) {
    return Promise.resolve();
  }
  if (!scriptPromise) {
    scriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = CHECKOUT_SCRIPT_SRC;
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => {
        scriptPromise = null; // allow a retry on a later call instead of caching a permanent failure
        reject(new Error("Failed to load Razorpay Checkout"));
      };
      document.body.appendChild(script);
    });
  }
  return scriptPromise;
}

/**
 * Opens Razorpay's Checkout modal — either to pay a pre-created order
 * (credit top-ups) or to authorize a subscription's payment mandate
 * (starting a trial / changing plans) — and resolves once the customer
 * completes it. The caller still has to verify an order-mode result's
 * signature server-side (billing-api.ts's verifyRazorpayPayment) before
 * trusting it; this hook only handles the client-side widget, never the
 * actual payment trust decision. Rejects if the customer dismisses the
 * modal without completing it.
 */
export function useRazorpayCheckout() {
  const openingRef = useRef(false);

  const open = useCallback(async (options: RazorpayCheckoutOptions): Promise<RazorpayCheckoutResult> => {
    if (openingRef.current) {
      throw new Error("A Checkout session is already open");
    }
    const keyId = process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID;
    if (!keyId) {
      throw new Error("Payments are not configured (NEXT_PUBLIC_RAZORPAY_KEY_ID is unset)");
    }

    await loadCheckoutScript();
    if (!window.Razorpay) {
      throw new Error("Razorpay Checkout failed to load");
    }

    openingRef.current = true;
    try {
      return await new Promise<RazorpayCheckoutResult>((resolve, reject) => {
        const razorpay = new window.Razorpay!({
          key: keyId,
          name: "Pacer",
          description: options.description,
          ...(options.mode === "order"
            ? { order_id: options.orderId, amount: options.amount, currency: options.currency }
            : { subscription_id: options.subscriptionId }),
          handler: (response: RazorpayCheckoutResult) => resolve(response),
          modal: { ondismiss: () => reject(new Error("Checkout was closed before completing")) },
        });
        razorpay.open();
      });
    } finally {
      openingRef.current = false;
    }
  }, []);

  return { open };
}
