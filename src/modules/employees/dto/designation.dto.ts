import { PartialType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value;

export class CreateDesignationDto {
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name!: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  description?: string;

  /**
   * Department that holders of this designation belong to. Employees given
   * the designation are moved there automatically. `null` removes the link.
   */
  @IsOptional()
  @IsUUID()
  departmentId?: string | null;
}

export class UpdateDesignationDto extends PartialType(CreateDesignationDto) {
  /** Inactive designations stay on employees but cannot be newly assigned. */
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
