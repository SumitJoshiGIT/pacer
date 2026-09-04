import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

// Duplicated from packages/shared/src/llm/provider.ts's SUPPORTED_PROVIDERS
// ids rather than imported: class-validator's @IsIn needs this array at
// class-definition time (import time), but @aetherintel/shared is ESM-only
// and this app compiles to CJS — the same ERR_REQUIRE_ESM issue every other
// static import of that package hits here (see shared-llm.provider.ts).
// Keep in sync with SUPPORTED_PROVIDERS's `id` list.
const PROVIDER_IDS = ['claude', 'gemini', 'openai', 'deepseek', 'ollama'] as const;
type ProviderId = (typeof PROVIDER_IDS)[number];

export class CreateLlmInstanceDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  label: string;

  // Fixed for the life of the instance — a provider switch means creating
  // a new instance and deleting the old one, not editing this in place
  // (see UpdateLlmInstanceDto, which has no provider field at all).
  @IsIn(PROVIDER_IDS)
  provider: ProviderId;

  @IsOptional()
  @IsString()
  @MinLength(1)
  apiKey?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  baseUrl?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  model?: string;
}
