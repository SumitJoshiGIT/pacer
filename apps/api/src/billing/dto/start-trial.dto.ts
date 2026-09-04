import { IsBoolean, IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class StartTrialDto {
  @IsString()
  @IsNotEmpty()
  planId: string;

  // Opts into the discounted, no-bundled-tokens variant — for orgs
  // answering queries with their own LLM key (org-configured llm-config)
  // instead of the platform's bundled allowance. Defaults to false.
  @IsOptional()
  @IsBoolean()
  byomDiscount?: boolean;
}
