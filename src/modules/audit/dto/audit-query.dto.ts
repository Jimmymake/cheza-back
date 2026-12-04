import { Transform, Type } from 'class-transformer';
import { IsDateString, IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export class AuditQueryDto {
  @IsOptional()
  @IsString()
  organizationId?: string;

  @IsOptional()
  @IsString()
  actorId?: string;

  @IsOptional()
  @IsString()
  action?: string;

  @IsOptional()
  @IsString()
  category?: string;

  @IsOptional()
  @IsString()
  targetType?: string;

  @IsOptional()
  @IsString()
  targetId?: string;

  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;

  /** `true` leaves out the routine session renewals (`auth.refreshed`). */
  @IsOptional()
  @IsIn(['true', 'false'])
  hideRoutine?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @Transform(({ value }) => (value ? new Date(value) : undefined))
  get fromDate(): Date | undefined {
    return this.from ? new Date(this.from) : undefined;
  }

  @Transform(({ value }) => (value ? new Date(value) : undefined))
  get toDate(): Date | undefined {
    return this.to ? new Date(this.to) : undefined;
  }
}
