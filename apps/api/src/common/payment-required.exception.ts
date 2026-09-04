import { HttpException, HttpStatus } from '@nestjs/common';

/** NestJS has no built-in HTTP 402 exception class — thrown by RetrievalService.synthesize() (and the equivalent worker paths) when an org's token allowance and credit balance are both exhausted. */
export class PaymentRequiredException extends HttpException {
  constructor(message = 'Token allowance and credit balance are both exhausted for this billing period') {
    super(message, HttpStatus.PAYMENT_REQUIRED);
  }
}
