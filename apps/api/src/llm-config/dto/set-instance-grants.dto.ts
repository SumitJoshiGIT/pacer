import { IsArray, IsUUID } from 'class-validator';

// Replace-all semantics for one (instance, project) pair — an empty array
// revokes every role's access to this instance in this project.
export class SetInstanceGrantsDto {
  @IsArray()
  @IsUUID('4', { each: true })
  roleIds: string[];
}
