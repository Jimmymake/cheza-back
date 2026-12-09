import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  Validate,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';
import { AttendanceStatus, WorkShift } from '@prisma/client';
import { validOfficeAddress } from '../attendance-rules';

@ValidatorConstraint({ name: 'officeAddress' })
class OfficeAddress implements ValidatorConstraintInterface {
  validate(value: unknown) {
    return typeof value === 'string' && validOfficeAddress(value);
  }
  defaultMessage() {
    return 'Each office address must look like 41.90.1.2 or 10.0.0.0/24';
  }
}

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

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** A supervisor's correction of one person's day. */
export class CorrectAttendanceDto {
  @IsUUID()
  employeeId!: string;

  @Matches(DAY, { message: 'date must look like 2026-12-07' })
  date!: string;

  /** East Africa clock time, 24-hour: 08:05. Empty removes the time. */
  @IsOptional()
  @Matches(/^(([01]\d|2[0-3]):[0-5]\d)?$/, {
    message: 'checkIn must look like 08:05',
  })
  checkIn?: string;

  @IsOptional()
  @Matches(/^(([01]\d|2[0-3]):[0-5]\d)?$/, {
    message: 'checkOut must look like 17:00',
  })
  checkOut?: string;

  /** Left out, it follows from the check-in time: present or late. */
  @IsOptional()
  @IsEnum(AttendanceStatus)
  status?: AttendanceStatus;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class SetShiftDto {
  @IsUUID()
  employeeId!: string;

  @IsEnum(WorkShift)
  shift!: WorkShift;
}

export class CheckCodeDto {
  @IsIn(['IN', 'OUT'])
  action!: 'IN' | 'OUT';
}

export class CheckDto extends CheckCodeDto {
  /** The six digits from the email. */
  @IsOptional()
  @Matches(/^\d{6}$/, { message: 'The code is six digits' })
  code?: string;
}

export class AttendanceSettingsDto {
  @Matches(TIME, { message: 'dayStart must look like 08:00' })
  dayStart!: string;

  @Matches(TIME, { message: 'dayEnd must look like 17:00' })
  dayEnd!: string;

  @Matches(TIME, { message: 'nightStart must look like 20:00' })
  nightStart!: string;

  @Matches(TIME, { message: 'nightEnd must look like 05:00' })
  nightEnd!: string;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(180)
  graceMinutes!: number;

  /** Office addresses (1.2.3.4) or ranges (10.0.0.0/24). Empty: no check. */
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @Validate(OfficeAddress, { each: true })
  officeIps!: string[];
}

/** Allow (or dismiss) an address people were turned away from. */
export class OfficeAddressDto {
  @IsString()
  @Validate(OfficeAddress)
  address!: string;

  @IsBoolean()
  allow!: boolean;
}
