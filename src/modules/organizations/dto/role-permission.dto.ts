import { IsString, Matches, MaxLength } from 'class-validator';

export class RolePermissionDto {
  /** A permission key such as `lead:read`. */
  @IsString()
  @MaxLength(100)
  @Matches(/^[a-z_]+(:[a-z_]+)+$/)
  permissionKey!: string;
}
