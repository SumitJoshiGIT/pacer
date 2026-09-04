import { IsInt, Min } from 'class-validator';

export class CreateCreditTopUpDto {
  // Paise — a minimum of 100 (₹1) guards against a Razorpay order that's
  // rejected outright for being below their own minimum amount.
  @IsInt()
  @Min(100)
  amountPaise: number;
}
