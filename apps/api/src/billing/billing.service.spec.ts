import { Test, TestingModule } from '@nestjs/testing';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { BillingService } from './billing.service';
import { PG_POOL } from '../database/database.module';
import { PaymentService } from '../payment/payment.service';
import { SHARED_BILLING } from './shared-billing.provider';

const planRow = {
  id: 'plan-1',
  key: 'starter',
  name: 'Starter',
  base_price_paise: '234900',
  token_price_paise: '15000',
  token_allowance: '2000000',
  currency: 'INR',
  razorpay_plan_id: 'rzp_plan_1',
  razorpay_plan_id_byom: 'rzp_plan_1_byom',
  active: true
};

describe('BillingService', () => {
  let service: BillingService;
  const query = jest.fn();
  const createOrder = jest.fn();
  const createSubscription = jest.fn();
  const cancelSubscription = jest.fn();
  const createPlan = jest.fn();
  const verifyPayment = jest.fn();
  const loadBillingState = jest.fn();

  beforeEach(async () => {
    jest.resetAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BillingService,
        { provide: PG_POOL, useValue: { query } },
        { provide: PaymentService, useValue: { createOrder, createSubscription, cancelSubscription, createPlan, verifyPayment } },
        { provide: SHARED_BILLING, useValue: { checkQuota: jest.fn(), recordUsage: jest.fn(), loadBillingState } }
      ]
    }).compile();

    service = module.get<BillingService>(BillingService);
  });

  describe('listPlans', () => {
    it('maps plan rows into camelCase summaries with a derived total price', async () => {
      query.mockResolvedValueOnce({ rows: [planRow] });

      const result = await service.listPlans();

      expect(result).toEqual([
        { id: 'plan-1', key: 'starter', name: 'Starter', basePricePaise: 234900, tokenPricePaise: 15000, totalPricePaise: 249900, tokenAllowance: 2000000, currency: 'INR' }
      ]);
    });
  });

  describe('getSubscription', () => {
    it('returns inactive defaults when the org has never engaged with billing', async () => {
      loadBillingState.mockResolvedValue(undefined);

      const result = await service.getSubscription('org-1');

      expect(result.status).toBe('inactive');
      expect(result.planId).toBeNull();
    });

    it('returns the plan display fields once a subscription with a plan exists', async () => {
      loadBillingState.mockResolvedValue({
        status: 'active',
        trialEndsAt: null,
        byomDiscount: false,
        tokenAllowanceUsed: 500000,
        creditBalanceCents: 100,
        planId: 'plan-1',
        tokenAllowance: 2000000,
        tokenPricePaise: 15000
      });
      query.mockResolvedValueOnce({ rows: [{ key: 'starter', name: 'Starter', currency: 'INR' }] });

      const result = await service.getSubscription('org-1');

      expect(result).toEqual({
        status: 'active',
        planId: 'plan-1',
        planKey: 'starter',
        planName: 'Starter',
        byomDiscount: false,
        trialEndsAt: null,
        tokenAllowance: 2000000,
        tokenAllowanceUsed: 500000,
        creditBalanceCents: 100,
        currency: 'INR'
      });
    });

    it('reports zero allowance for a byom_discount subscription', async () => {
      loadBillingState.mockResolvedValue({
        status: 'active',
        trialEndsAt: null,
        byomDiscount: true,
        tokenAllowanceUsed: 0,
        creditBalanceCents: 500,
        planId: 'plan-1',
        tokenAllowance: 2000000,
        tokenPricePaise: 15000
      });
      query.mockResolvedValueOnce({ rows: [{ key: 'starter', name: 'Starter', currency: 'INR' }] });

      const result = await service.getSubscription('org-1');

      expect(result.tokenAllowance).toBe(0);
    });
  });

  describe('startTrial', () => {
    it('rejects when the org already has an active subscription', async () => {
      query.mockResolvedValueOnce({ rows: [{ status: 'active' }] });

      await expect(service.startTrial('org-1', { planId: 'plan-1' })).rejects.toThrow(ConflictException);
    });

    it('throws NotFoundException for an unknown plan', async () => {
      query.mockResolvedValueOnce({ rows: [] }); // no existing subscription
      query.mockResolvedValueOnce({ rows: [] }); // requirePlanRow

      await expect(service.startTrial('org-1', { planId: 'missing' })).rejects.toThrow(NotFoundException);
    });

    it('reuses an already-persisted razorpay_plan_id instead of creating a new Razorpay plan', async () => {
      query.mockResolvedValueOnce({ rows: [] }); // no existing subscription
      query.mockResolvedValueOnce({ rows: [planRow] }); // requirePlanRow
      createSubscription.mockResolvedValue({ id: 'sub_1' });
      query.mockResolvedValueOnce({ rows: [] }); // upsert subscriptions
      loadBillingState.mockResolvedValue({
        status: 'trialing',
        trialEndsAt: '2099-01-01T00:00:00.000Z',
        byomDiscount: false,
        tokenAllowanceUsed: 0,
        creditBalanceCents: 0,
        planId: 'plan-1',
        tokenAllowance: 2000000,
        tokenPricePaise: 15000
      });
      query.mockResolvedValueOnce({ rows: [{ key: 'starter', name: 'Starter', currency: 'INR' }] });

      await service.startTrial('org-1', { planId: 'plan-1' });

      expect(createPlan).not.toHaveBeenCalled();
      expect(createSubscription).toHaveBeenCalledWith(
        expect.objectContaining({ planId: 'rzp_plan_1', notes: { orgId: 'org-1' } })
      );
    });

    it('lazily creates the Razorpay plan resource when none is persisted yet, and uses the BYOM-discounted price when byomDiscount is set', async () => {
      query.mockResolvedValueOnce({ rows: [] }); // no existing subscription
      query.mockResolvedValueOnce({ rows: [{ ...planRow, razorpay_plan_id_byom: null }] }); // requirePlanRow
      createPlan.mockResolvedValue({ id: 'rzp_plan_new_byom' });
      query.mockResolvedValueOnce({ rows: [] }); // UPDATE plans SET razorpay_plan_id_byom
      createSubscription.mockResolvedValue({ id: 'sub_1' });
      query.mockResolvedValueOnce({ rows: [] }); // upsert subscriptions
      loadBillingState.mockResolvedValue({
        status: 'trialing',
        trialEndsAt: '2099-01-01T00:00:00.000Z',
        byomDiscount: true,
        tokenAllowanceUsed: 0,
        creditBalanceCents: 0,
        planId: 'plan-1',
        tokenAllowance: 2000000,
        tokenPricePaise: 15000
      });
      query.mockResolvedValueOnce({ rows: [{ key: 'starter', name: 'Starter', currency: 'INR' }] });

      await service.startTrial('org-1', { planId: 'plan-1', byomDiscount: true });

      // base_price_paise only (234900), not base+token, since byomDiscount strips the token component
      expect(createPlan).toHaveBeenCalledWith({ name: 'Starter (BYOM)', amountPaise: 234900, currency: 'INR' });
    });
  });

  describe('changePlan', () => {
    it('throws NotFoundException when the org has no subscription at all', async () => {
      query.mockResolvedValueOnce({ rows: [] });
      await expect(service.changePlan('org-1', { planId: 'plan-1' })).rejects.toThrow(NotFoundException);
    });

    it('rejects a plan change while trialing', async () => {
      query.mockResolvedValueOnce({ rows: [{ status: 'trialing', razorpay_subscription_id: 'sub_old' }] });
      await expect(service.changePlan('org-1', { planId: 'plan-1' })).rejects.toThrow(ConflictException);
    });

    it('cancels the old Razorpay subscription and creates a new one', async () => {
      query.mockResolvedValueOnce({ rows: [{ status: 'active', razorpay_subscription_id: 'sub_old' }] });
      query.mockResolvedValueOnce({ rows: [planRow] }); // requirePlanRow
      cancelSubscription.mockResolvedValue({ id: 'sub_old', status: 'cancelled' });
      createSubscription.mockResolvedValue({ id: 'sub_new' });
      query.mockResolvedValueOnce({ rows: [] }); // UPDATE subscriptions
      loadBillingState.mockResolvedValue({
        status: 'active',
        trialEndsAt: null,
        byomDiscount: false,
        tokenAllowanceUsed: 0,
        creditBalanceCents: 0,
        planId: 'plan-1',
        tokenAllowance: 2000000,
        tokenPricePaise: 15000
      });
      query.mockResolvedValueOnce({ rows: [{ key: 'starter', name: 'Starter', currency: 'INR' }] });

      await service.changePlan('org-1', { planId: 'plan-1' });

      expect(cancelSubscription).toHaveBeenCalledWith('sub_old');
      expect(createSubscription).toHaveBeenCalledWith(expect.objectContaining({ planId: 'rzp_plan_1' }));
    });
  });

  describe('createCreditTopUp', () => {
    it('creates a Razorpay order and inserts a credit_topup payments row', async () => {
      createOrder.mockResolvedValue({ id: 'order_1', currency: 'INR' });
      query.mockResolvedValueOnce({ rows: [] });

      const result = await service.createCreditTopUp('org-1', 50000);

      expect(createOrder).toHaveBeenCalledWith(
        expect.objectContaining({ amount: 50000, currency: 'INR', notes: { orgId: 'org-1', purpose: 'credit_topup' } })
      );
      expect(query.mock.calls[0][0]).toContain('INSERT INTO payments');
      expect(query.mock.calls[0][1]).toEqual(['org-1', 'order_1', 50000, 'INR']);
      expect(result).toEqual({ orderId: 'order_1', amountPaise: 50000, currency: 'INR' });
    });

    // Regression: a full-UUID orgId embedded verbatim in the receipt
    // overflowed Razorpay's 56-char receipt limit and made every credit
    // top-up 400 — caught via live testing against Razorpay's real
    // test-mode API, not by the mocked unit test above.
    it('keeps the generated receipt within Razorpay\'s 56-char limit even for a full-length UUID orgId', async () => {
      createOrder.mockResolvedValue({ id: 'order_1', currency: 'INR' });
      query.mockResolvedValueOnce({ rows: [] });

      await service.createCreditTopUp('724e3497-49e5-42b8-bd8e-c5dfb1315155', 50000);

      const receipt = createOrder.mock.calls[0][0].receipt as string;
      expect(receipt.length).toBeLessThanOrEqual(56);
    });
  });

  describe('confirmCreditTopUp', () => {
    it('returns success:false without touching the DB when the signature is invalid', async () => {
      verifyPayment.mockReturnValue({ success: false, paymentId: 'pay_1', orderId: 'order_1' });

      const result = await service.confirmCreditTopUp('order_1', 'pay_1', 'bad-sig');

      expect(result).toEqual({ success: false });
      expect(query).not.toHaveBeenCalled();
    });

    it('marks the payment paid and credits the wallet on a valid signature', async () => {
      verifyPayment.mockReturnValue({ success: true, paymentId: 'pay_1', orderId: 'order_1' });
      query.mockResolvedValueOnce({ rows: [{ org_id: 'org-1', credit_cents: '50000' }] }); // UPDATE ... RETURNING
      query.mockResolvedValueOnce({ rows: [] }); // upsert into subscriptions

      const result = await service.confirmCreditTopUp('order_1', 'pay_1', 'good-sig');

      expect(result).toEqual({ success: true });
      expect(query.mock.calls[0][0]).toContain("status = 'paid'");
      expect(query.mock.calls[1][1]).toEqual(['org-1', 50000]);
    });

    // Regression: an org can buy credits before ever starting a trial (no
    // subscriptions row exists yet). A plain `UPDATE ... WHERE org_id`
    // silently affects 0 rows in that case and the paid credit vanishes
    // with no error — caught via live testing (a real ₹500 test payment
    // showed "Credits added" but the balance stayed ₹0). Must be an
    // upsert so the credit always lands somewhere.
    it('creates a subscriptions row when crediting an org that has never started a trial', async () => {
      verifyPayment.mockReturnValue({ success: true, paymentId: 'pay_1', orderId: 'order_1' });
      query.mockResolvedValueOnce({ rows: [{ org_id: 'org-1', credit_cents: '50000' }] }); // UPDATE ... RETURNING
      query.mockResolvedValueOnce({ rows: [] }); // upsert into subscriptions

      await service.confirmCreditTopUp('order_1', 'pay_1', 'good-sig');

      expect(query.mock.calls[1][0]).toContain('INSERT INTO subscriptions');
      expect(query.mock.calls[1][0]).toContain('ON CONFLICT');
      expect(query.mock.calls[1][1]).toEqual(['org-1', 50000]);
    });

    it('is idempotent — a second confirmation is a safe no-op via the status=created guard', async () => {
      verifyPayment.mockReturnValue({ success: true, paymentId: 'pay_1', orderId: 'order_1' });
      query.mockResolvedValueOnce({ rows: [] }); // UPDATE ... RETURNING matches nothing (already 'paid')

      const result = await service.confirmCreditTopUp('order_1', 'pay_1', 'good-sig');

      expect(result).toEqual({ success: true });
      expect(query).toHaveBeenCalledTimes(1); // no second UPDATE to subscriptions
    });
  });

  describe('getUsageSummary', () => {
    it('maps daily aggregation rows into UsagePoints', async () => {
      query.mockResolvedValueOnce({
        rows: [{ date: '2026-08-01', input_tokens: '1000', output_tokens: '200', cost_paise: '9' }]
      });

      const result = await service.getUsageSummary('org-1', new Date('2026-08-01'), new Date('2026-08-31'));

      expect(result).toEqual([{ date: '2026-08-01', inputTokens: 1000, outputTokens: 200, costPaise: 9 }]);
    });
  });

  describe('handleWebhookEvent', () => {
    it('activates the subscription on subscription.activated', async () => {
      query.mockResolvedValueOnce({ rows: [] });
      await service.handleWebhookEvent({
        event: 'subscription.activated',
        contains: ['subscription'],
        created_at: 0,
        payload: { subscription: { entity: { id: 'sub_1' } } }
      });
      expect(query.mock.calls[0][0]).toContain("status = 'active'");
      expect(query.mock.calls[0][1]).toEqual(['sub_1']);
    });

    it('marks the subscription past_due on subscription.halted', async () => {
      query.mockResolvedValueOnce({ rows: [] });
      await service.handleWebhookEvent({
        event: 'subscription.halted',
        contains: ['subscription'],
        created_at: 0,
        payload: { subscription: { entity: { id: 'sub_1' } } }
      });
      expect(query.mock.calls[0][0]).toContain("status = 'past_due'");
    });

    it('cancels the subscription on subscription.cancelled', async () => {
      query.mockResolvedValueOnce({ rows: [] });
      await service.handleWebhookEvent({
        event: 'subscription.cancelled',
        contains: ['subscription'],
        created_at: 0,
        payload: { subscription: { entity: { id: 'sub_1' } } }
      });
      expect(query.mock.calls[0][0]).toContain("status = 'cancelled'");
    });

    it('marks the payment paid and credits the org wallet on payment.captured', async () => {
      query.mockResolvedValueOnce({ rows: [{ org_id: 'org-1', credit_cents: '50000' }] }); // UPDATE payments ... RETURNING
      query.mockResolvedValueOnce({ rows: [] }); // UPDATE subscriptions credit_balance_cents

      await service.handleWebhookEvent({
        event: 'payment.captured',
        contains: ['payment'],
        created_at: 0,
        payload: { payment: { entity: { id: 'pay_1', order_id: 'order_1' } } }
      });

      expect(query.mock.calls[0][0]).toContain("status = 'paid'");
      expect(query.mock.calls[1][1]).toEqual(['org-1', 50000]);
    });

    it('is a no-op when the order is already marked paid (idempotent against the confirm path)', async () => {
      query.mockResolvedValueOnce({ rows: [] }); // UPDATE payments ... RETURNING matches nothing

      await service.handleWebhookEvent({
        event: 'payment.captured',
        contains: ['payment'],
        created_at: 0,
        payload: { payment: { entity: { id: 'pay_1', order_id: 'order_1' } } }
      });

      expect(query).toHaveBeenCalledTimes(1);
    });

    it('does nothing for an unrecognized event type', async () => {
      await service.handleWebhookEvent({ event: 'refund.processed', contains: [], created_at: 0 });
      expect(query).not.toHaveBeenCalled();
    });
  });
});
