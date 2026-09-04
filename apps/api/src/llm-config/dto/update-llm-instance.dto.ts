import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class UpdateLlmInstanceDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  label?: string;

  // Omit to leave the currently-stored key untouched (e.g. saving a new
  // label shouldn't force re-entering the key). Since provider is
  // immutable after creation, there's no "switching providers invalidates
  // the old key" case to handle here — unlike the single-instance design
  // this replaces.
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
