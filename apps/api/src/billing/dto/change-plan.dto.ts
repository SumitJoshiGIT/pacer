import { IsBoolean, IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class ChangePlanDto {
  @IsString()
  @IsNotEmpty()
  planId: string;

  @IsOptional()
  @IsBoolean()
  byomDiscount?: boolean;
}
