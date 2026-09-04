import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CreateRazorpayOrderDto } from './dto/create-razorpay-order.dto';
import { VerifyRazorpayPaymentDto } from './dto/verify-razorpay-payment.dto';
import { PaymentService } from './payment.service';

// The webhook callback route (POST payments/razorpay/callback) lives in
// billing/razorpay-webhook.controller.ts instead of here — its business
// logic (subscription/credit-purchase state transitions) belongs to
// BillingService, and having it live here would mean PaymentModule
// depending on BillingModule while BillingModule also depends on
// PaymentModule (for order/subscription creation) — a real circular
// dependency for no benefit, avoidable by keeping this controller a pure
// Razorpay-API wrapper with no billing business logic of its own.
@Controller('payments/razorpay')
export class PaymentController {
  constructor(private readonly paymentService: PaymentService) {}

  @UseGuards(JwtAuthGuard)
  @Post('orders')
  createOrder(@Body() dto: CreateRazorpayOrderDto) {
    return this.paymentService.createOrder(dto);
  }

  @UseGuards(JwtAuthGuard)
  @Post('verify')
  verifyPayment(@Body() dto: VerifyRazorpayPaymentDto) {
    return this.paymentService.verifyPayment(dto);
  }
}
