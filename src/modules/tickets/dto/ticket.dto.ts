import { Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { TicketCategory, TicketPriority, TicketStatus } from '@prisma/client';

export class CreateTicketDto {
  /** The player's phone number in any usual format: 0712…, 254712…, +254 712… */
  @IsString()
  @MaxLength(30)
  playerPhone!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  playerName?: string;

  @IsEnum(TicketCategory)
  category!: TicketCategory;

  @IsOptional()
  @IsEnum(TicketPriority)
  priority?: TicketPriority;

  @IsString()
  @MinLength(3)
  @MaxLength(160)
  subject!: string;

  @IsString()
  @MinLength(3)
  @MaxLength(4000)
  description!: string;
}

/** Working a ticket. Closing and reopening have their own routes. */
export class UpdateTicketDto {
  @IsOptional()
  @IsIn([TicketStatus.OPEN, TicketStatus.IN_PROGRESS, TicketStatus.RESOLVED])
  status?: TicketStatus;

  @IsOptional()
  @IsEnum(TicketPriority)
  priority?: TicketPriority;

  @IsOptional()
  @IsEnum(TicketCategory)
  category?: TicketCategory;

  /** How the problem was solved. Needed when the status becomes RESOLVED. */
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  resolution?: string;
}

export class AssignTicketDto {
  /** The person who will work the ticket, or `null` to take it off them. */
  @ValidateIf((dto: AssignTicketDto) => dto.userId !== null)
  @IsUUID()
  userId!: string | null;
}

export class CommentDto {
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  body!: string;
}

export class TicketQueryDto {
  @IsOptional()
  @IsEnum(TicketStatus)
  status?: TicketStatus;

  @IsOptional()
  @IsEnum(TicketPriority)
  priority?: TicketPriority;

  @IsOptional()
  @IsEnum(TicketCategory)
  category?: TicketCategory;

  /** `me`, `unassigned`, or a user id. */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  assignedTo?: string;

  /** A phone number, a ticket number (TKT-0012 or 12), or words from the subject. */
  @IsOptional()
  @IsString()
  @MaxLength(80)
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
