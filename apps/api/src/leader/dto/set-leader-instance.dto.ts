import { IsUUID, ValidateIf } from 'class-validator';

// Same nullable-but-required shape as llm-config's SetProjectDefaultDto:
// null explicitly clears the project's leader, distinct from omitting the
// field entirely (which class-validator would reject).
export class SetLeaderInstanceDto {
  @ValidateIf((o: SetLeaderInstanceDto) => o.instanceId !== null)
  @IsUUID()
  instanceId: string | null;
}
