import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { CallOutcome } from '@prisma/client';

export const MAX_IMPORT_ROWS = 5000;
export const MAX_ASSIGN_ROWS = 2000;

export const LEAD_STAGES = [
  'not_called',
  'called',
  'callback',
  'registered',
  'deposited',
] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];

export class ImportLeadRowDto {
  /** As it appears in the file; the server tidies it up. */
  @IsString()
  @MaxLength(40)
  phone!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;
}

export class ImportLeadsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_IMPORT_ROWS)
  @ValidateNested({ each: true })
  @Type(() => ImportLeadRowDto)
  leads!: ImportLeadRowDto[];

  /** Hand every new number to this telemarketer straight away. */
  @IsOptional()
  @IsUUID()
  assignToUserId?: string;
}

export class AssignLeadsDto {
  /** The numbers to move. Leave out when using `takeUnassigned`. */
  @ValidateIf((dto: AssignLeadsDto) => dto.takeUnassigned === undefined)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_ASSIGN_ROWS)
  @IsUUID(undefined, { each: true })
  leadIds?: string[];

  /** Instead of picking numbers: take this many from the unassigned pool, oldest first. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_ASSIGN_ROWS)
  takeUnassigned?: number;

  /** The telemarketer to give them to; null puts them back in the pool. */
  @ValidateIf((dto: AssignLeadsDto) => dto.userId !== null)
  @IsUUID()
  userId!: string | null;
}

export class LogCallDto {
  @IsEnum(CallOutcome)
  outcome!: CallOutcome;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  /** When to ring again. Only kept for a CALL_BACK outcome. */
  @IsOptional()
  @IsISO8601()
  callbackAt?: string;
}

export class LeadQueryDto {
  /** A telemarketer's user id, or `unassigned`. Ignored for people who only see their own numbers. */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  assignedTo?: string;

  @IsOptional()
  @IsIn(LEAD_STAGES)
  stage?: LeadStage;

  /** Part of a phone number. */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  search?: string;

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

export class LeadIdsQueryDto extends LeadQueryDto {
  /** How many numbers to pick from the top of the list. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_ASSIGN_ROWS)
  take!: number;
}

export class LeadSummaryQueryDto {
  /** A telemarketer's user id, or `unassigned`. Only the lead and Super Admin can use it. */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  assignedTo?: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A period of whole days, East Africa Time. Left out, it is the last 30 days. */
export class PerformanceQueryDto {
  @IsOptional()
  @Matches(DAY, { message: 'from must look like 2026-12-04' })
  from?: string;

  @IsOptional()
  @Matches(DAY, { message: 'to must look like 2026-12-04' })
  to?: string;
}

/** The daily hand-out of unassigned numbers to every telemarketer. */
export class LeadScheduleDto {
  @IsBoolean()
  enabled!: boolean;

  /** Numbers each telemarketer gets on a hand-out day. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  perPerson!: number;

  /** East Africa Time, 24-hour: 08:00. */
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'time must look like 08:00',
  })
  time!: string;

  /** 1 is Monday, 7 is Sunday. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(7)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(7, { each: true })
  days!: number[];

  @IsIn(['ADD', 'TOP_UP'])
  mode!: 'ADD' | 'TOP_UP';
}

export class ReferralLinkDto {
  /** The whole ChezaScore link, or just its code. */
  @IsString()
  @MaxLength(300)
  link!: string;
}

/** Removes many numbers at once: the ones listed, or every number in the company. */
export class DeleteLeadsDto {
  @ValidateIf((dto: DeleteLeadsDto) => dto.all !== true)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_ASSIGN_ROWS)
  @IsUUID(undefined, { each: true })
  leadIds?: string[];

  /** True removes every number, whoever holds it. */
  @IsOptional()
  @IsBoolean()
  all?: boolean;
}
