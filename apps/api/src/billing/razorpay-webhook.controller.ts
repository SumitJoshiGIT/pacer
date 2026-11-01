import { BadRequestException, Controller, Headers, HttpCode, Post, Req, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { PaymentService } from '../payment/payment.service';
import { BillingService } from './billing.service';
import { RazorpayWebhookEventDto } from '../payment/dto/razorpay-webhook-event.dto';

// No JwtAuthGuard: Razorpay calls this server-to-server, signature-verified instead.
@Controller('payments/razorpay')
export class RazorpayWebhookController {
  constructor(
    private readonly paymentService: PaymentService,
    private readonly billingService: BillingService
  ) {}

  @Post('callback')
  @HttpCode(200)
  async callback(
    @Req() req: Request,
    @Headers('x-razorpay-signature') signature: string | undefined,
    @Headers('x-razorpay-event-id') eventId: string | undefined,
  ) {
    if (!req.rawBody) {
      throw new BadRequestException('Missing request body');
    }
    if (!this.paymentService.verifyWebhookSignature(req.rawBody, signature)) {
      throw new UnauthorizedException('Invalid webhook signature');
    }

    await this.billingService.handleWebhookEvent(req.body as RazorpayWebhookEventDto, eventId);
    return { received: true };
  }
}
