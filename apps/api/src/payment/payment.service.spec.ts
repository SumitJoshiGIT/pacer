import { createHmac } from 'node:crypto';
import { PaymentService } from './payment.service';

const ordersCreate = jest.fn();
const subscriptionsCreate = jest.fn();
const subscriptionsCancel = jest.fn();

jest.mock('razorpay', () => {
  return jest.fn().mockImplementation(() => ({
    orders: { create: ordersCreate },
    subscriptions: { create: subscriptionsCreate, cancel: subscriptionsCancel },
  }));
});

describe('PaymentService', () => {
  let service: PaymentService;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.RAZORPAY_KEY_ID = 'key-id';
    process.env.RAZORPAY_KEY_SECRET = 'key-secret';
    process.env.RAZORPAY_WEBHOOK_SECRET = 'webhook-secret';
    service = new PaymentService();
  });

  describe('createOrder', () => {
    it('creates a Razorpay order with the given params', async () => {
      ordersCreate.mockResolvedValue({ id: 'order_1', amount: 10000, currency: 'INR', status: 'created' });

      const result = await service.createOrder({ amount: 10000, currency: 'INR', receipt: 'r1' });

      expect(ordersCreate).toHaveBeenCalledWith({ amount: 10000, currency: 'INR', receipt: 'r1', notes: undefined });
      expect(result).toEqual({ id: 'order_1', amount: 10000, currency: 'INR', status: 'created' });
    });

    it('lazily constructs the Razorpay client only once', async () => {
      ordersCreate.mockResolvedValue({ id: 'order_1' });
      await service.createOrder({ amount: 100, currency: 'INR', receipt: 'r1' });
      await service.createOrder({ amount: 200, currency: 'INR', receipt: 'r2' });
      expect(jest.requireMock('razorpay')).toHaveBeenCalledTimes(1);
    });
  });

  describe('verifyPayment', () => {
    function sign(orderId: string, paymentId: string): string {
      return createHmac('sha256', 'key-secret').update(`${orderId}|${paymentId}`).digest('hex');
    }

    it('accepts a valid checkout signature', () => {
      const signature = sign('order_1', 'pay_1');
      const result = service.verifyPayment({ razorpay_order_id: 'order_1', razorpay_payment_id: 'pay_1', razorpay_signature: signature });
      expect(result).toEqual({ success: true, paymentId: 'pay_1', orderId: 'order_1', status: 'verified' });
    });

    it('rejects a forged signature', () => {
      const result = service.verifyPayment({
        razorpay_order_id: 'order_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: 'not-the-real-signature',
      });
      expect(result.success).toBe(false);
    });

    it('rejects when RAZORPAY_KEY_SECRET is not configured', () => {
      delete process.env.RAZORPAY_KEY_SECRET;
      const result = service.verifyPayment({ razorpay_order_id: 'order_1', razorpay_payment_id: 'pay_1', razorpay_signature: 'x' });
      expect(result).toEqual({ success: false, paymentId: 'pay_1', orderId: 'order_1', message: 'Razorpay is not configured' });
    });
  });

  describe('verifyWebhookSignature', () => {
    function sign(body: string): string {
      return createHmac('sha256', 'webhook-secret').update(body).digest('hex');
    }

    it('accepts a valid webhook signature over the raw body', () => {
      const body = Buffer.from('{"event":"payment.captured"}');
      expect(service.verifyWebhookSignature(body, sign(body.toString('utf8')))).toBe(true);
    });

    it('rejects a forged webhook signature', () => {
      const body = Buffer.from('{"event":"payment.captured"}');
      expect(service.verifyWebhookSignature(body, 'forged')).toBe(false);
    });

    it('rejects a missing signature header', () => {
      expect(service.verifyWebhookSignature(Buffer.from('{}'), undefined)).toBe(false);
    });

    it('rejects when RAZORPAY_WEBHOOK_SECRET is not configured', () => {
      delete process.env.RAZORPAY_WEBHOOK_SECRET;
      const body = Buffer.from('{}');
      expect(service.verifyWebhookSignature(body, sign('{}'))).toBe(false);
    });
  });

  describe('createSubscription', () => {
    it('creates a subscription against the given plan with a 120-cycle total_count', async () => {
      subscriptionsCreate.mockResolvedValue({ id: 'sub_1', status: 'created' });

      const result = await service.createSubscription({ planId: 'plan_1', startAt: 12345 });

      expect(subscriptionsCreate).toHaveBeenCalledWith({
        plan_id: 'plan_1',
        total_count: 120,
        customer_notify: 1,
        start_at: 12345,
        notes: undefined,
      });
      expect(result).toEqual({ id: 'sub_1', status: 'created' });
    });
  });

  describe('cancelSubscription', () => {
    it('cancels the given subscription', async () => {
      subscriptionsCancel.mockResolvedValue({ id: 'sub_1', status: 'cancelled' });
      const result = await service.cancelSubscription('sub_1');
      expect(subscriptionsCancel).toHaveBeenCalledWith('sub_1');
      expect(result).toEqual({ id: 'sub_1', status: 'cancelled' });
    });
  });
});
