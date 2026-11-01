import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool } from 'pg';
import { PG_POOL } from '../database/database.module';
import { PaymentService } from '../payment/payment.service';
import { RazorpayWebhookEventDto } from '../payment/dto/razorpay-webhook-event.dto';
import { SHARED_BILLING, type SharedBillingGateway } from './shared-billing.provider';
import { StartTrialDto } from './dto/start-trial.dto';
import { ChangePlanDto } from './dto/change-plan.dto';
import { PlanSummary, SubscriptionSummary, UsagePoint, CreditTopUpResult } from './interfaces/billing.interface';

const TRIAL_DURATION_MS = 7 * 24 * 60 * 60 * 1000;

interface PlanRow {
  id: string;
  key: string;
  name: string;
  base_price_paise: string;
  token_price_paise: string;
  token_allowance: string;
  currency: string;
  razorpay_plan_id: string | null;
  razorpay_plan_id_byom: string | null;
  active: boolean;
}

function mapPlanRow(row: PlanRow): PlanSummary {
  const basePricePaise = Number(row.base_price_paise);
  const tokenPricePaise = Number(row.token_price_paise);
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    basePricePaise,
    tokenPricePaise,
    totalPricePaise: basePricePaise + tokenPricePaise,
    tokenAllowance: Number(row.token_allowance),
    currency: row.currency
  };
}

function extractEntityId(payload: Record<string, unknown> | undefined, key: string): string | undefined {
  const entity = (payload?.[key] as { entity?: { id?: string; order_id?: string } } | undefined)?.entity;
  return entity?.id;
}

/**
 * Business logic layered over PaymentService's generic Razorpay wrapper —
 * plans, per-org subscriptions, trial tracking, and pay-as-you-go credit
 * top-ups. Metering itself (checkQuota/recordUsage) lives in
 * @pacer/shared so apps/worker's processors can call the identical
 * logic without a NestJS DI container — this service only composes it for
 * the parts that genuinely need HTTP/DB orchestration (Razorpay calls,
 * plan catalog, usage aggregation for the billing tab's chart).
 */
@Injectable()
export class BillingService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly paymentService: PaymentService,
    @Inject(SHARED_BILLING) private readonly shared: SharedBillingGateway
  ) {}

  async listPlans(): Promise<PlanSummary[]> {
    const result = await this.pool.query<PlanRow>(
      `SELECT id, key, name, base_price_paise, token_price_paise, token_allowance, currency, razorpay_plan_id, razorpay_plan_id_byom, active
         FROM plans WHERE active = true ORDER BY sort_order`
    );
    return result.rows.map(mapPlanRow);
  }

  private async requirePlanRow(planId: string): Promise<PlanRow> {
    const result = await this.pool.query<PlanRow>(`SELECT * FROM plans WHERE id = $1 AND active = true`, [planId]);
    if (result.rows.length === 0) {
      throw new NotFoundException('Plan not found');
    }
    return result.rows[0];
  }

  /**
   * Lazily creates (and persists back onto the plan row) the Razorpay-side
   * plan resource the first time a given tier/BYOM-discount combination is
   * actually subscribed to — no dashboard pre-configuration step required,
   * same lazy-self-seeding idiom RoleService uses for system roles.
   */
  private async resolveRazorpayPlanId(plan: PlanRow, byomDiscount: boolean): Promise<string> {
    const existing = byomDiscount ? plan.razorpay_plan_id_byom : plan.razorpay_plan_id;
    if (existing) {
      return existing;
    }

    const basePricePaise = Number(plan.base_price_paise);
    const tokenPricePaise = Number(plan.token_price_paise);
    const amountPaise = byomDiscount ? basePricePaise : basePricePaise + tokenPricePaise;

    const razorpayPlan = await this.paymentService.createPlan({
      name: byomDiscount ? `${plan.name} (BYOM)` : plan.name,
      amountPaise,
      currency: plan.currency
    });

    const column = byomDiscount ? 'razorpay_plan_id_byom' : 'razorpay_plan_id';
    await this.pool.query(`UPDATE plans SET ${column} = $1 WHERE id = $2`, [razorpayPlan.id, plan.id]);
    return razorpayPlan.id;
  }

  async getSubscription(orgId: string): Promise<SubscriptionSummary> {
    const state = await this.shared.loadBillingState(this.pool, orgId);
    if (!state || !state.planId) {
      return {
        status: state?.status ?? 'inactive',
        planId: null,
        planKey: null,
        planName: null,
        byomDiscount: state?.byomDiscount ?? false,
        trialEndsAt: state?.trialEndsAt ?? null,
        tokenAllowance: 0,
        tokenAllowanceUsed: state?.tokenAllowanceUsed ?? 0,
        creditBalanceCents: state?.creditBalanceCents ?? 0,
        currency: null,
        razorpaySubscriptionId: state?.razorpaySubscriptionId ?? null
      };
    }

    const planResult = await this.pool.query<{ key: string; name: string; currency: string }>(
      `SELECT key, name, currency FROM plans WHERE id = $1`,
      [state.planId]
    );
    const plan = planResult.rows[0];

    return {
      status: state.status,
      planId: state.planId,
      planKey: plan?.key ?? null,
      planName: plan?.name ?? null,
      byomDiscount: state.byomDiscount,
      trialEndsAt: state.trialEndsAt,
      tokenAllowance: state.byomDiscount ? 0 : state.tokenAllowance,
      tokenAllowanceUsed: state.tokenAllowanceUsed,
      creditBalanceCents: state.creditBalanceCents,
      currency: plan?.currency ?? null,
      razorpaySubscriptionId: state.razorpaySubscriptionId
    };
  }

  async startTrial(orgId: string, dto: StartTrialDto): Promise<SubscriptionSummary> {
    const existing = await this.pool.query<{ status: string; trial_ends_at: string | null }>(
      `SELECT status, trial_ends_at FROM subscriptions WHERE org_id = $1`,
      [orgId],
    );
    const existingStatus = existing.rows[0]?.status;
    if (existingStatus && existingStatus !== 'cancelled' && existingStatus !== 'inactive') {
      throw new ConflictException('This org already has a subscription — use the change-plan endpoint instead');
    }
    // One trial per org: cancelling must not hand out another free period.
    if (existing.rows[0]?.trial_ends_at) {
      throw new ConflictException('This org has already used its trial — choose a plan instead');
    }

    const plan = await this.requirePlanRow(dto.planId);
    const byomDiscount = dto.byomDiscount ?? false;
    const razorpayPlanId = await this.resolveRazorpayPlanId(plan, byomDiscount);

    const trialEndsAt = new Date(Date.now() + TRIAL_DURATION_MS);
    const subscription = await this.paymentService.createSubscription({
      planId: razorpayPlanId,
      startAt: Math.floor(trialEndsAt.getTime() / 1000),
      notes: { orgId }
    });

    await this.pool.query(
      `INSERT INTO subscriptions (org_id, plan_id, byom_discount, razorpay_subscription_id, status, trial_ends_at, current_period_start, token_allowance_used, credit_balance_cents)
       VALUES ($1, $2, $3, $4, 'trialing', $5, now(), 0, 0)
       ON CONFLICT (org_id) DO UPDATE SET
         plan_id = $2, byom_discount = $3, razorpay_subscription_id = $4, status = 'trialing',
         trial_ends_at = $5, current_period_start = now(), token_allowance_used = 0, updated_at = now()`,
      [orgId, plan.id, byomDiscount, subscription.id, trialEndsAt]
    );

    return this.getSubscription(orgId);
  }

  async changePlan(orgId: string, dto: ChangePlanDto): Promise<SubscriptionSummary> {
    const current = await this.pool.query<{ status: string; razorpay_subscription_id: string | null }>(
      `SELECT status, razorpay_subscription_id FROM subscriptions WHERE org_id = $1`,
      [orgId]
    );
    const row = current.rows[0];
    if (!row) {
      throw new NotFoundException('No subscription for this org yet — start a trial first');
    }
    // Cancel-and-recreate plan switching (no proration) has no correct
    // answer for "how much trial time survives a swap" — block outright
    // rather than silently mishandling that edge case.
    if (row.status === 'trialing') {
      throw new ConflictException('Cannot change plans during an active trial — wait for the trial to convert to active first');
    }

    const plan = await this.requirePlanRow(dto.planId);
    const byomDiscount = dto.byomDiscount ?? false;
    const razorpayPlanId = await this.resolveRazorpayPlanId(plan, byomDiscount);

    if (row.razorpay_subscription_id) {
      await this.paymentService.cancelSubscription(row.razorpay_subscription_id);
    }
    const subscription = await this.paymentService.createSubscription({ planId: razorpayPlanId, notes: { orgId } });

    // 'inactive' until Razorpay reports the new mandate authorized. Marking it
    // active here would grant the new plan without any payment.
    await this.pool.query(
      `UPDATE subscriptions SET plan_id = $2, byom_discount = $3, razorpay_subscription_id = $4, status = 'inactive',
              updated_at = now()
        WHERE org_id = $1`,
      [orgId, plan.id, byomDiscount, subscription.id]
    );

    return this.getSubscription(orgId);
  }

  async createCreditTopUp(orgId: string, amountPaise: number): Promise<CreditTopUpResult> {
    const order = await this.paymentService.createOrder({
      amount: amountPaise,
      currency: 'INR',
      // Razorpay caps `receipt` at 56 chars — a full orgId UUID plus
      // prefix/timestamp overflows that, so only a short slice of the
      // orgId is embedded here; the full orgId lives in `notes` instead,
      // which has no such length limit.
      receipt: `credit-${orgId.slice(0, 8)}-${Date.now()}`,
      notes: { orgId, purpose: 'credit_topup' }
    });

    await this.pool.query(
      `INSERT INTO payments (org_id, purpose, razorpay_order_id, amount_paise, credit_cents, currency, status)
       VALUES ($1, 'credit_topup', $2, $3, $3, $4, 'created')`,
      [orgId, order.id, amountPaise, order.currency]
    );

    return { orderId: order.id, amountPaise, currency: order.currency };
  }

  /**
   * Called synchronously right after the frontend's Checkout flow
   * completes — verifying the signature and crediting the wallet
   * immediately, rather than depending entirely on the webhook (which
   * needs a real public endpoint Razorpay can reach, not available in
   * every dev environment). The webhook's own `payment.captured` handler
   * calls the same applyCreditTopUp() below, guarded by `status =
   * 'created'`, so whichever path arrives first wins and the other is a
   * safe no-op — the webhook stays a reliability backstop, not the only
   * path to a credited wallet.
   */
  async confirmCreditTopUp(orderId: string, paymentId: string, signature: string): Promise<{ success: boolean }> {
    const result = this.paymentService.verifyPayment({
      razorpay_order_id: orderId,
      razorpay_payment_id: paymentId,
      razorpay_signature: signature
    });
    if (!result.success) {
      return { success: false };
    }
    await this.applyCreditTopUp(orderId, paymentId);
    return { success: true };
  }

  private async applyCreditTopUp(orderId: string, paymentId: string | null): Promise<void> {
    const updated = await this.pool.query<{ org_id: string; credit_cents: string | null }>(
      `UPDATE payments SET status = 'paid', razorpay_payment_id = $2
        WHERE razorpay_order_id = $1 AND status = 'created'
        RETURNING org_id, credit_cents`,
      [orderId, paymentId]
    );
    const row = updated.rows[0];
    if (row?.credit_cents) {
      // Upsert, not a plain UPDATE: an org can buy credits before ever
      // starting a trial/plan (no subscriptions row exists yet) — a
      // WHERE-only UPDATE would silently affect 0 rows and the paid
      // credit would vanish with no error. status defaults to 'inactive'
      // on first insert (not the column's own 'trialing' default) since
      // buying credits alone doesn't start a trial.
      await this.pool.query(
        `INSERT INTO subscriptions (org_id, status, credit_balance_cents)
         VALUES ($1, 'inactive', $2)
         ON CONFLICT (org_id) DO UPDATE SET credit_balance_cents = subscriptions.credit_balance_cents + $2, updated_at = now()`,
        [row.org_id, Number(row.credit_cents)]
      );
    }
  }

  async getUsageSummary(orgId: string, from: Date, to: Date): Promise<UsagePoint[]> {
    const result = await this.pool.query<{ date: string; input_tokens: string; output_tokens: string; cost_paise: string }>(
      `SELECT to_char(created_at, 'YYYY-MM-DD') AS date,
              SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens, SUM(cost_paise) AS cost_paise
         FROM token_usage_events
        WHERE org_id = $1 AND created_at >= $2 AND created_at <= $3
        GROUP BY date
        ORDER BY date`,
      [orgId, from, to]
    );
    return result.rows.map((row) => ({
      date: row.date,
      inputTokens: Number(row.input_tokens),
      outputTokens: Number(row.output_tokens),
      costPaise: Number(row.cost_paise)
    }));
  }

  /**
   * Called only after RazorpayWebhookController has verified the signature.
   * Razorpay redelivers, so each event id is claimed once. The claim is
   * released on failure, because that redelivery is then the retry we need.
   */
  async handleWebhookEvent(event: RazorpayWebhookEventDto, eventId?: string): Promise<void> {
    if (eventId) {
      const claimed = await this.pool.query(`INSERT INTO razorpay_webhook_events (event_id) VALUES ($1) ON CONFLICT DO NOTHING`, [eventId]);
      if (claimed.rowCount === 0) return;
    }
    try {
      await this.applyWebhookEvent(event);
    } catch (err) {
      if (eventId) await this.pool.query(`DELETE FROM razorpay_webhook_events WHERE event_id = $1`, [eventId]);
      throw err;
    }
  }

  private async applyWebhookEvent(event: RazorpayWebhookEventDto): Promise<void> {
    switch (event.event) {
      case 'subscription.activated': {
        const subscriptionId = extractEntityId(event.payload, 'subscription');
        if (subscriptionId) {
          // A late activation must not revive a subscription already cancelled.
          await this.pool.query(
            `UPDATE subscriptions SET status = 'active', updated_at = now() WHERE razorpay_subscription_id = $1 AND status <> 'cancelled'`,
            [subscriptionId],
          );
        }
        break;
      }
      case 'subscription.charged': {
        const subscriptionId = extractEntityId(event.payload, 'subscription');
        if (subscriptionId) {
          // A successful charge is what starts a billing period.
          await this.pool.query(
            `UPDATE subscriptions
                SET status = 'active', token_allowance_used = 0, current_period_start = now(), updated_at = now()
              WHERE razorpay_subscription_id = $1 AND status <> 'cancelled'`,
            [subscriptionId],
          );
        }
        break;
      }
      case 'subscription.pending':
      case 'subscription.halted': {
        const subscriptionId = extractEntityId(event.payload, 'subscription');
        if (subscriptionId) {
          await this.pool.query(`UPDATE subscriptions SET status = 'past_due', updated_at = now() WHERE razorpay_subscription_id = $1`, [
            subscriptionId
          ]);
        }
        break;
      }
      case 'subscription.cancelled':
      case 'subscription.completed': {
        const subscriptionId = extractEntityId(event.payload, 'subscription');
        if (subscriptionId) {
          await this.pool.query(`UPDATE subscriptions SET status = 'cancelled', updated_at = now() WHERE razorpay_subscription_id = $1`, [
            subscriptionId
          ]);
        }
        break;
      }
      case 'payment.captured': {
        const paymentEntity = event.payload?.payment as { entity?: { id?: string; order_id?: string } } | undefined;
        const orderId = paymentEntity?.entity?.order_id;
        const paymentId = paymentEntity?.entity?.id;
        if (!orderId) {
          break;
        }
        // Same applyCreditTopUp() the synchronous confirmCreditTopUp()
        // path calls right after Checkout completes — whichever arrives
        // first wins (status = 'created' guard makes the second a no-op),
        // so this is a reliability backstop, not the only path.
        await this.applyCreditTopUp(orderId, paymentId ?? null);
        break;
      }
      default:
        // Unrecognized event types are acknowledged, not treated as
        // errors — Razorpay's webhook event set is larger than what this
        // pass reacts to, and returning a non-200 would just trigger
        // pointless retries for events we deliberately don't handle.
        break;
    }
  }
}
