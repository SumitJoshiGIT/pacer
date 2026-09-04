import { IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export class QueryRequestDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  question: string;

  // Which BYOM instance answers this query, from whatever the caller is
  // granted in this project (GET projects/:projectId/llm-instances) —
  // omit to use the project's default instance.
  @IsOptional()
  @IsUUID()
  instanceId?: string;
}
