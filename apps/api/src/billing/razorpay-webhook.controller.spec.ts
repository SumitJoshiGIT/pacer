import type { Request } from 'express';
import { RazorpayWebhookController } from './razorpay-webhook.controller';
import { PaymentService } from '../payment/payment.service';
import { BillingService } from './billing.service';

describe('RazorpayWebhookController', () => {
  const verifyWebhookSignature = jest.fn();
  const handleWebhookEvent = jest.fn();
  let controller: RazorpayWebhookController;

  beforeEach(() => {
    jest.resetAllMocks();
    controller = new RazorpayWebhookController(
      { verifyWebhookSignature } as unknown as PaymentService,
      { handleWebhookEvent } as unknown as BillingService
    );
  });

  function makeRequest(body: Record<string, unknown>, rawBody: Buffer = Buffer.from('{}')): Request {
    return { rawBody, body } as unknown as Request;
  }

  it('throws BadRequestException when the raw body is missing', async () => {
    const req = { body: {} } as unknown as Request;
    await expect(controller.callback(req, 'sig', undefined)).rejects.toThrow('Missing request body');
  });

  it('throws UnauthorizedException on an invalid signature', async () => {
    verifyWebhookSignature.mockReturnValue(false);
    const req = makeRequest({ event: 'payment.captured' });

    await expect(controller.callback(req, 'bad-sig', undefined)).rejects.toThrow('Invalid webhook signature');
    expect(handleWebhookEvent).not.toHaveBeenCalled();
  });

  it('dispatches to BillingService and acknowledges on a valid signature', async () => {
    verifyWebhookSignature.mockReturnValue(true);
    const req = makeRequest({ event: 'payment.captured' });

    const result = await controller.callback(req, 'good-sig', 'evt-1');

    expect(handleWebhookEvent).toHaveBeenCalledWith({ event: 'payment.captured' }, 'evt-1');
    expect(result).toEqual({ received: true });
  });
});
