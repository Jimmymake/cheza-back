import { Type } from 'class-transformer';
import { IsInt, IsOptional, Matches, Max, Min } from 'class-validator';

export const REFERRAL_CODE = /^[A-Za-z0-9]{4,32}$/;

export class PlayerByPhoneQueryDto {
  /** Kenyan number in any common form: 0712345678, 254712345678, +254712345678. */
  @Matches(/^(\+?254|0)[17]\d{8}$/, {
    message: 'phone must be a Kenyan mobile number',
  })
  phone!: string;
}

export class SignupsQueryDto {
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
}
