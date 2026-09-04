import { Injectable } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import Razorpay from 'razorpay';
import { CreateRazorpayOrderDto } from './dto/create-razorpay-order.dto';
import { VerifyRazorpayPaymentDto } from './dto/verify-razorpay-payment.dto';
import {
  CreatePlanParams,
  CreateSubscriptionParams,
  RazorpayOrder,
  RazorpayPlan,
  RazorpaySubscription,
  RazorpayVerifyResult,
} from './interfaces/razorpay.interface';

/**
 * Thin wrapper around the Razorpay SDK — Orders (one-off payments, used for
 * pay-as-you-go credit top-ups) and Subscriptions (recurring plan billing).
 * Signature verification is hand-rolled (HMAC-SHA256 + timingSafeEqual)
 * rather than the SDK's own validateWebhookSignature/
 * validatePaymentVerification helpers, which compare with a naive `===`
 * (confirmed by reading the installed package's source) — this matches the
 * timing-safe comparison GithubService.verifySignature and
 * SlackService.verifySignature already use for their own webhooks.
 */
@Injectable()
export class PaymentService {
  private client: Razorpay | undefined;

  private getClient(): Razorpay {
    if (!this.client) {
      const keyId = process.env.RAZORPAY_KEY_ID;
      const keySecret = process.env.RAZORPAY_KEY_SECRET;
      if (!keyId || !keySecret) {
        throw new Error('Razorpay is not configured (RAZORPAY_KEY_ID/RAZORPAY_KEY_SECRET)');
      }
      this.client = new Razorpay({ key_id: keyId, key_secret: keySecret });
    }
    return this.client;
  }

  async createOrder(dto: CreateRazorpayOrderDto): Promise<RazorpayOrder> {
    return this.getClient().orders.create({
      amount: dto.amount,
      currency: dto.currency,
      receipt: dto.receipt,
      notes: dto.notes,
    });
  }

  /** Checkout signature: HMAC-SHA256 over `${order_id}|${payment_id}`, keyed with RAZORPAY_KEY_SECRET — distinct payload and secret from the webhook signature below. */
  verifyPayment(dto: VerifyRazorpayPaymentDto): RazorpayVerifyResult {
    const keySecret = process.env.RAZORPAY_KEY_SECRET;
    if (!keySecret) {
      return { success: false, paymentId: dto.razorpay_payment_id, orderId: dto.razorpay_order_id, message: 'Razorpay is not configured' };
    }
    const payload = `${dto.razorpay_order_id}|${dto.razorpay_payment_id}`;
    const valid = verifyHmac(payload, dto.razorpay_signature, keySecret);
    return {
      success: valid,
      paymentId: dto.razorpay_payment_id,
      orderId: dto.razorpay_order_id,
      status: valid ? 'verified' : 'invalid_signature',
    };
  }

  /**
   * Webhook signature: HMAC-SHA256 over the RAW request body, keyed with
   * RAZORPAY_WEBHOOK_SECRET (a distinct secret from RAZORPAY_KEY_SECRET,
   * configured separately on Razorpay's dashboard). Callers must pass the
   * exact bytes Razorpay signed — see main.ts's express.json() verify
   * callback, the same req.rawBody mechanism GithubService/SlackService
   * already rely on — a value re-serialized from the parsed DTO would not
   * byte-match and would always fail verification.
   */
  verifyWebhookSignature(rawBody: Buffer, signatureHeader: string | undefined): boolean {
    const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
    if (!signatureHeader || !webhookSecret) {
      return false;
    }
    return verifyHmac(rawBody.toString('utf8'), signatureHeader, webhookSecret);
  }

  async createSubscription(params: CreateSubscriptionParams): Promise<RazorpaySubscription> {
    return this.getClient().subscriptions.create({
      plan_id: params.planId,
      // Razorpay requires a finite total_count; 120 monthly cycles (10
      // years) is the common "effectively indefinite" convention rather
      // than a real fixed-term commitment — cancelled/recreated on a real
      // plan change (see BillingService), not expected to ever run out
      // naturally.
      total_count: 120,
      customer_notify: 1,
      start_at: params.startAt,
      notes: params.notes,
    });
  }

  async cancelSubscription(subscriptionId: string): Promise<RazorpaySubscription> {
    return this.getClient().subscriptions.cancel(subscriptionId);
  }

  /** Monthly plan resource on Razorpay's side — BillingService creates one lazily, the first time a given tier/BYOM-discount combination is actually subscribed to, rather than requiring dashboard pre-configuration. */
  async createPlan(params: CreatePlanParams): Promise<RazorpayPlan> {
    return this.getClient().plans.create({
      period: 'monthly',
      interval: 1,
      item: { name: params.name, amount: params.amountPaise, currency: params.currency },
    });
  }
}

function verifyHmac(payload: string, signature: string, secret: string): boolean {
  const expected = createHmac('sha256', secret).update(payload).digest('hex');
  const expectedBuf = Buffer.from(expected);
  const actualBuf = Buffer.from(signature);
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, actualBuf);
}
