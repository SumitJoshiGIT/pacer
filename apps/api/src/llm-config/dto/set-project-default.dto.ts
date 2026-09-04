import { IsUUID, ValidateIf } from 'class-validator';

// instanceId is required but nullable — null explicitly clears the
// project's default (falls back to the platform default), distinct from
// omitting the field entirely (which class-validator would reject).
export class SetProjectDefaultDto {
  @ValidateIf((o: SetProjectDefaultDto) => o.instanceId !== null)
  @IsUUID()
  instanceId: string | null;
}
