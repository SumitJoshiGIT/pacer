import { Module } from '@nestjs/common';
import { PaymentModule } from '../payment/payment.module';
import { BillingController, PlansController } from './billing.controller';
import { RazorpayWebhookController } from './razorpay-webhook.controller';
import { BillingService } from './billing.service';
import { SHARED_BILLING, createSharedBillingGateway } from './shared-billing.provider';

@Module({
  imports: [PaymentModule],
  controllers: [BillingController, PlansController, RazorpayWebhookController],
  providers: [BillingService, { provide: SHARED_BILLING, useFactory: createSharedBillingGateway }],
  exports: [BillingService, SHARED_BILLING]
})
export class BillingModule {}
