import { IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

// Exactly one of targetInstanceId/targetUserId is required — enforced in
// LeaderService (a cross-field rule, same as the DB's own
// CHECK (num_nonnulls(...) = 1)), not here: this app's DTOs keep
// per-field validation only, business rules live in the service layer
// (see e.g. SetInstanceGrantsDto).
export class CreateClarificationRequestDto {
  @IsOptional()
  @IsUUID()
  targetInstanceId?: string;

  @IsOptional()
  @IsUUID()
  targetUserId?: string;

  @IsOptional()
  @IsUUID()
  subjectTaskId?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  question: string;
}
