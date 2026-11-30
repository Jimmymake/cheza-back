import { IsOptional, IsString, MaxLength } from 'class-validator';

export class PermissionOverrideDto {
  @IsString()
  permissionKey!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
