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

/** Numbers per upload when LEADS_MAX_IMPORT_ROWS is not set. */
export const DEFAULT_IMPORT_ROWS = 5000;
/** The most LEADS_MAX_IMPORT_ROWS can allow: beyond this a request is too big to accept. */
export const IMPORT_ROWS_CEILING = 20000;

/**
 * How many numbers one upload may hold: LEADS_MAX_IMPORT_ROWS from `.env`.
 * Read when asked, not when the file loads, so the value from `.env` is there.
 */
export function maxImportRows(): number {
  const set = Number(process.env.LEADS_MAX_IMPORT_ROWS);
  if (!Number.isInteger(set) || set < 1) return DEFAULT_IMPORT_ROWS;
  return Math.min(set, IMPORT_ROWS_CEILING);
}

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
  // The configured limit is checked in the service; this only stops absurd sizes.
  @ArrayMaxSize(IMPORT_ROWS_CEILING)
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

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** How long without a deposit makes a player "gone quiet". */
export class LeadTeamSettingsDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  quietDays!: number;

  /** Days a new player stays with Acquisition before moving to Conversion. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  firstDepositDays?: number;
}

export const LEAD_CATEGORIES = [
  'ACQUISITION',
  'CONVERSION',
  'RETENTION',
  'ACTIVE',
] as const;

/** Places numbers in a category by hand; AUTO lets the system sort them again. */
export class MoveLeadsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_ASSIGN_ROWS)
  @IsUUID(undefined, { each: true })
  leadIds!: string[];

  @IsIn([...LEAD_CATEGORIES, 'AUTO'])
  category!: (typeof LEAD_CATEGORIES)[number] | 'AUTO';
}

/** Which team's hand-out schedule. Left out, it is Acquisition. */
export class LeadTeamQueryDto {
  @IsOptional()
  @IsIn(['ACQUISITION', 'CONVERSION', 'RETENTION'])
  team?: 'ACQUISITION' | 'CONVERSION' | 'RETENTION';
}

export class LeadQueryDto {
  /** Only numbers of this category: ACQUISITION, CONVERSION, RETENTION or ACTIVE. */
  @IsOptional()
  @IsIn(LEAD_CATEGORIES)
  category?: (typeof LEAD_CATEGORIES)[number];

  /** Only numbers given to their telemarketer on this day (East Africa Time): 2026-12-09. */
  @IsOptional()
  @Matches(DAY, { message: 'assignedOn must look like 2026-12-09' })
  assignedOn?: string;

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

  /**
   * With a period, registrations, depositing players and the amount are
   * those of these days only (East Africa Time). Left out, they are all-time.
   */
  @IsOptional()
  @Matches(DAY, { message: 'from must look like 2026-12-04' })
  from?: string;

  @IsOptional()
  @Matches(DAY, { message: 'to must look like 2026-12-04' })
  to?: string;
}

/** Which days of a month had numbers given out, for the calendar above the list. */
export class LeadDaysQueryDto {
  /** 2026-12. Left out, it is the current month (East Africa Time). */
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, {
    message: 'month must look like 2026-12',
  })
  month?: string;

  /** A telemarketer's user id. Only the lead and Super Admin can use it. */
  @IsOptional()
  @IsUUID()
  assignedTo?: string;
}

/** A period of whole days, East Africa Time. Left out, it is the last 30 days. */
export class PerformanceQueryDto {
  @IsOptional()
  @Matches(DAY, { message: 'from must look like 2026-12-04' })
  from?: string;

  @IsOptional()
  @Matches(DAY, { message: 'to must look like 2026-12-04' })
  to?: string;
}

/** The players counted for a person over a period, a page at a time. */
export class PlayersQueryDto extends PerformanceQueryDto {
  /** Whose players. Only the lead and Super Admin can choose; left out, everyone's. */
  @IsOptional()
  @IsUUID()
  userId?: string;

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

  /**
   * The days to hand out on, from the current month: 2026-12-15. Days that
   * have passed and Sundays are refused.
   */
  @IsArray()
  @ArrayMaxSize(31)
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    each: true,
    message: 'each date must look like 2026-12-15',
  })
  dates!: string[];

  @IsIn(['ADD', 'TOP_UP'])
  mode!: 'ADD' | 'TOP_UP';
}

export class ReferralLinkDto {
  /** The whole ChezaScore link, or just its code. */
  @IsString()
  @MaxLength(300)
  link!: string;
}

/**
 * Removes many numbers at once: the ones listed, the ones one telemarketer
 * holds, or every number in the company.
 */
export class DeleteLeadsDto {
  @ValidateIf(
    (dto: DeleteLeadsDto) => dto.all !== true && dto.assignedToId == null,
  )
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_ASSIGN_ROWS)
  @IsUUID(undefined, { each: true })
  leadIds?: string[];

  /** Removes every number this telemarketer holds now. */
  @IsOptional()
  @IsUUID()
  assignedToId?: string;

  /** True removes every number, whoever holds it. */
  @IsOptional()
  @IsBoolean()
  all?: boolean;
}

/** true starts the figures again from now; false undoes the reset. */
export class ResetFiguresDto {
  @IsBoolean()
  reset!: boolean;
}
