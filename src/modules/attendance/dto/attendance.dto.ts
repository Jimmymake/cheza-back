import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { AttendanceStatus } from '@prisma/client';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export class RegisterQueryDto {
  /** The day to show, East Africa Time. Today when left out. */
  @IsOptional()
  @Matches(DAY, { message: 'date must look like 2026-12-07' })
  date?: string;
}

export class SummaryQueryDto {
  @Matches(DAY, { message: 'from must look like 2026-12-01' })
  from!: string;

  @Matches(DAY, { message: 'to must look like 2026-12-31' })
  to!: string;
}

export class MarkEntryDto {
  @IsUUID()
  employeeId!: string;

  @IsEnum(AttendanceStatus)
  status!: AttendanceStatus;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class MarkRegisterDto {
  @Matches(DAY, { message: 'date must look like 2026-12-07' })
  date!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @ValidateNested({ each: true })
  @Type(() => MarkEntryDto)
  entries!: MarkEntryDto[];
}
