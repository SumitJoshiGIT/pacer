// jwt-auth.guard.ts (imported for JwtAuthGuard) pulls in better-auth.instance.ts,
// which imports the `better-auth` package — ESM-only, unparseable by Jest's
// default CJS transform. Same fix as llm-config.controller.spec.ts.
jest.mock('../auth/better-auth.instance', () => ({
  jwksUrl: 'https://example.com/api/v1/auth/jwks'
}));

import { BillingController, PlansController } from './billing.controller';
import { BillingService } from './billing.service';

describe('BillingController', () => {
  const getSubscription = jest.fn();
  const startTrial = jest.fn();
  const changePlan = jest.fn();
  const createCreditTopUp = jest.fn();
  const confirmCreditTopUp = jest.fn();
  const getUsageSummary = jest.fn();
  const listPlans = jest.fn();
  let controller: BillingController;
  let plansController: PlansController;

  beforeEach(() => {
    jest.resetAllMocks();
    const service = {
      getSubscription,
      startTrial,
      changePlan,
      createCreditTopUp,
      confirmCreditTopUp,
      getUsageSummary,
      listPlans,
    } as unknown as BillingService;
    controller = new BillingController(service);
    plansController = new PlansController(service);
  });

  it('getSubscription delegates to the service', async () => {
    getSubscription.mockResolvedValue({ status: 'active' });
    await expect(controller.getSubscription('org-1')).resolves.toEqual({ status: 'active' });
    expect(getSubscription).toHaveBeenCalledWith('org-1');
  });

  it('startTrial delegates to the service', async () => {
    startTrial.mockResolvedValue({ status: 'trialing' });
    await controller.startTrial('org-1', { planId: 'plan-1' });
    expect(startTrial).toHaveBeenCalledWith('org-1', { planId: 'plan-1' });
  });

  it('changePlan delegates to the service', async () => {
    changePlan.mockResolvedValue({ status: 'active' });
    await controller.changePlan('org-1', { planId: 'plan-2' });
    expect(changePlan).toHaveBeenCalledWith('org-1', { planId: 'plan-2' });
  });

  it('createCreditTopUp delegates to the service', async () => {
    createCreditTopUp.mockResolvedValue({ orderId: 'order_1' });
    await controller.createCreditTopUp('org-1', { amountPaise: 50000 });
    expect(createCreditTopUp).toHaveBeenCalledWith('org-1', 50000);
  });

  it('confirmCreditTopUp delegates to the service', async () => {
    confirmCreditTopUp.mockResolvedValue({ success: true });
    const dto = { razorpay_order_id: 'order_1', razorpay_payment_id: 'pay_1', razorpay_signature: 'sig_1' };
    await expect(controller.confirmCreditTopUp(dto)).resolves.toEqual({ success: true });
    expect(confirmCreditTopUp).toHaveBeenCalledWith('order_1', 'pay_1', 'sig_1');
  });

  it('getUsage parses the from/to query params into Dates', async () => {
    getUsageSummary.mockResolvedValue([]);
    await controller.getUsage('org-1', '2026-08-01', '2026-08-31');
    expect(getUsageSummary).toHaveBeenCalledWith('org-1', new Date('2026-08-01'), new Date('2026-08-31'));
  });

  it('PlansController.list delegates to the service, unscoped by org', async () => {
    listPlans.mockResolvedValue([{ key: 'starter' }]);
    await expect(plansController.list()).resolves.toEqual([{ key: 'starter' }]);
  });
});
