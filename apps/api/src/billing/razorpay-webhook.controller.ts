import { BadRequestException, Controller, Headers, HttpCode, Post, Req, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { PaymentService } from '../payment/payment.service';
import { BillingService } from './billing.service';
import { RazorpayWebhookEventDto } from '../payment/dto/razorpay-webhook-event.dto';

// Registered at the same path the original (now-stub-only) PaymentController
// route used — see payment.controller.ts's own comment for why this lives
// in billing/ instead: the business logic here (subscription/credit state
// transitions) belongs to BillingService, and having it in PaymentController
// would create a circular module dependency. No JwtAuthGuard — this is
// called server-to-server by Razorpay, signature-verified instead.
@Controller('payments/razorpay')
export class RazorpayWebhookController {
  constructor(
    private readonly paymentService: PaymentService,
    private readonly billingService: BillingService
  ) {}

  @Post('callback')
  @HttpCode(200)
  async callback(@Req() req: Request, @Headers('x-razorpay-signature') signature: string | undefined) {
    if (!req.rawBody) {
      throw new BadRequestException('Missing request body');
    }
    if (!this.paymentService.verifyWebhookSignature(req.rawBody, signature)) {
      throw new UnauthorizedException('Invalid webhook signature');
    }

    await this.billingService.handleWebhookEvent(req.body as RazorpayWebhookEventDto);
    return { received: true };
  }
}
