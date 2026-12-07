import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CallOutcome, Prisma } from '@prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { AuthUser } from '@/types/auth-user.interface';
import { PerformanceQueryDto } from './dto/lead.dto';
import { LeadsService } from './leads.service';

/** Days are counted the way the team works them: East Africa Time, no summer time. */
export const REPORT_TIME_ZONE = 'Africa/Nairobi';
const ZONE_OFFSET_HOURS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_DAYS = 30;
const MAX_DAYS = 366;

interface Range {
  from: string;
  to: string;
  /** First instant of `from` and first instant after `to`, as UTC for the database. */
  start: string;
  end: string;
  days: string[];
}

interface DayCalls {
  day: string;
  userId: string;
  calls: number;
  numbers: number;
}
interface PersonNumbers {
  userId: string;
  numbers: number;
}
interface OutcomeCount {
  userId: string;
  outcome: CallOutcome;
  count: number;
}
interface PersonAmount {
  userId: string;
  amount: string;
}
interface DayCredit {
  day: string;
  userId: string;
  count: number;
}

export interface PerformanceDay {
  date: string;
  calls: number;
  registered: number;
  deposited: number;
}

export interface PerformanceWeek extends Omit<PerformanceDay, 'date'> {
  /** The Monday the week starts on. */
  weekStart: string;
  /** Days in the week with at least one call. */
  activeDays: number;
}

const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);
const dayTime = (day: string) => Date.parse(`${day}T00:00:00Z`);
/** A UTC instant written the way a `timestamp` column compares it. */
const dbTime = (time: number) =>
  new Date(time).toISOString().replace('T', ' ').replace('Z', '');

function today(): string {
  return isoDay(Date.now() + ZONE_OFFSET_HOURS * 60 * 60 * 1000);
}

function mondayOf(day: string): string {
  const time = dayTime(day);
  const weekday = (new Date(time).getUTCDay() + 6) % 7;
  return isoDay(time - weekday * DAY_MS);
}

/** Adds amounts up without losing cents: "1500.00". */
function money(rows: PersonAmount[]): string {
  return rows
    .reduce((total, row) => total.plus(row.amount), new Prisma.Decimal(0))
    .toFixed(2);
}

/** Adds the days up into Monday-to-Sunday weeks, oldest first. */
export function tallyWeeks(days: PerformanceDay[]): PerformanceWeek[] {
  const weeks = new Map<string, PerformanceWeek>();
  for (const day of days) {
    const weekStart = mondayOf(day.date);
    const week = weeks.get(weekStart) ?? {
      weekStart,
      calls: 0,
      registered: 0,
      deposited: 0,
      activeDays: 0,
    };
    week.calls += day.calls;
    week.registered += day.registered;
    week.deposited += day.deposited;
    if (day.calls > 0) week.activeDays++;
    weeks.set(weekStart, week);
  }
  return [...weeks.values()];
}

/**
 * What telemarketers did over a period: calls made, numbers reached, and the
 * registrations and deposits counted for them, day by day. The Leads pages show
 * where the numbers stand now; this shows the work over time.
 */
@Injectable()
export class LeadPerformanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly leads: LeadsService,
  ) {}

  /** Everyone's totals for the period, and the team's figures per day. */
  async team(query: PerformanceQueryDto, user: AuthUser) {
    const range = this.range(query);
    const organizationId = user.organizationId;
    const [members, rows] = await Promise.all([
      this.leads.telemarketers(organizationId),
      this.collect(organizationId, range),
    ]);

    // Someone who has left the team still shows if they worked in the period.
    const known = new Set(members.map((member) => member.id));
    const strangers = [
      ...new Set(
        [...rows.calls, ...rows.registered, ...rows.deposited]
          .map((row) => row.userId)
          .filter((id) => !known.has(id)),
      ),
    ];
    const former = strangers.length
      ? await this.prisma.user.findMany({
          where: { id: { in: strangers } },
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            status: true,
          },
        })
      : [];

    const sum = <T extends { userId: string }>(
      list: T[],
      userId: string,
      value: (row: T) => number,
    ) =>
      list.reduce(
        (total, row) => (row.userId === userId ? total + value(row) : total),
        0,
      );

    const people = [...members, ...former].map((person) => {
      const calls = rows.calls.filter((row) => row.userId === person.id);
      return {
        ...person,
        calls: calls.reduce((total, row) => total + row.calls, 0),
        numbers:
          rows.numbers.find((row) => row.userId === person.id)?.numbers ?? 0,
        activeDays: calls.length,
        interested: sum(
          rows.outcomes.filter((row) => row.outcome === 'INTERESTED'),
          person.id,
          (row) => row.count,
        ),
        registered: sum(rows.registered, person.id, (row) => row.count),
        deposited: sum(rows.deposited, person.id, (row) => row.count),
        depositAmount: money(
          rows.amounts.filter((row) => row.userId === person.id),
        ),
      };
    });

    const days = this.days(range, rows);
    return {
      from: range.from,
      to: range.to,
      timeZone: REPORT_TIME_ZONE,
      totals: {
        ...this.totals(days, rows.reached),
        depositAmount: money(rows.amounts),
      },
      days,
      weeks: tallyWeeks(days),
      people,
    };
  }

  /** One person's work over the period. */
  async person(userId: string, query: PerformanceQueryDto, user: AuthUser) {
    const range = this.range(query);
    const organizationId = user.organizationId;
    const person = await this.prisma.user.findFirst({
      where: { id: userId, memberships: { some: { organizationId } } },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        status: true,
      },
    });
    if (!person)
      throw new NotFoundException('That person is not in this company');

    const rows = await this.collect(organizationId, range, userId);
    const days = this.days(range, rows);
    const outcomes = Object.fromEntries(
      Object.values(CallOutcome).map((outcome) => [
        outcome,
        rows.outcomes.find((row) => row.outcome === outcome)?.count ?? 0,
      ]),
    ) as Record<CallOutcome, number>;

    return {
      person,
      from: range.from,
      to: range.to,
      timeZone: REPORT_TIME_ZONE,
      totals: {
        ...this.totals(days, rows.reached),
        depositAmount: money(rows.amounts),
      },
      outcomes,
      days,
      weeks: tallyWeeks(days),
    };
  }

  private totals(days: PerformanceDay[], numbers: number) {
    const add = (pick: (day: PerformanceDay) => number) =>
      days.reduce((total, day) => total + pick(day), 0);
    const calls = add((day) => day.calls);
    const activeDays = days.filter((day) => day.calls > 0).length;
    return {
      calls,
      /** Different numbers rung; a number rung twice counts once. */
      numbers,
      registered: add((day) => day.registered),
      deposited: add((day) => day.deposited),
      activeDays,
      callsPerActiveDay: activeDays ? Math.round(calls / activeDays) : 0,
    };
  }

  /** One row per day in the range, so a quiet day shows as zero, not a gap. */
  private days(
    range: Range,
    rows: {
      calls: DayCalls[];
      registered: DayCredit[];
      deposited: DayCredit[];
    },
  ): PerformanceDay[] {
    const byDay = new Map<string, PerformanceDay>(
      range.days.map((date) => [
        date,
        { date, calls: 0, registered: 0, deposited: 0 },
      ]),
    );
    for (const row of rows.calls) {
      const day = byDay.get(row.day);
      if (day) day.calls += row.calls;
    }
    for (const row of rows.registered) {
      const day = byDay.get(row.day);
      if (day) day.registered += row.count;
    }
    for (const row of rows.deposited) {
      const day = byDay.get(row.day);
      if (day) day.deposited += row.count;
    }
    return [...byDay.values()];
  }

  private range(query: PerformanceQueryDto): Range {
    const to = query.to ?? today();
    const from =
      query.from ?? isoDay(dayTime(to) - (DEFAULT_DAYS - 1) * DAY_MS);
    const first = dayTime(from);
    const last = dayTime(to);
    if (Number.isNaN(first) || Number.isNaN(last)) {
      throw new BadRequestException('Dates must look like 2026-12-04');
    }
    if (first > last) {
      throw new BadRequestException('The start date is after the end date');
    }
    const count = Math.round((last - first) / DAY_MS) + 1;
    if (count > MAX_DAYS) {
      throw new BadRequestException('Choose a period of one year or less');
    }
    const shift = ZONE_OFFSET_HOURS * 60 * 60 * 1000;
    return {
      from,
      to,
      start: dbTime(first - shift),
      end: dbTime(last + DAY_MS - shift),
      days: Array.from({ length: count }, (_, index) =>
        isoDay(first + index * DAY_MS),
      ),
    };
  }

  private async collect(organizationId: string, range: Range, userId?: string) {
    const localDay = (column: string) =>
      Prisma.sql`to_char((${Prisma.raw(column)} AT TIME ZONE 'UTC') AT TIME ZONE ${REPORT_TIME_ZONE}, 'YYYY-MM-DD')`;
    const within = (column: string) =>
      Prisma.sql`${Prisma.raw(column)} >= ${range.start}::timestamp AND ${Prisma.raw(column)} < ${range.end}::timestamp`;
    const caller = userId
      ? Prisma.sql`AND user_id = ${userId}::uuid`
      : Prisma.empty;
    const credited = userId
      ? Prisma.sql`AND credited_to_id = ${userId}::uuid`
      : Prisma.sql`AND credited_to_id IS NOT NULL`;
    const callsWhere = Prisma.sql`organization_id = ${organizationId}::uuid AND ${within('called_at')} ${caller}`;

    const [calls, numbers, reached, outcomes, registered, deposited, amounts] =
      await Promise.all([
        this.prisma.$queryRaw<DayCalls[]>`
          SELECT ${localDay('called_at')} AS day, user_id AS "userId",
                 count(*)::int AS calls, count(DISTINCT lead_id)::int AS numbers
          FROM lead_calls WHERE ${callsWhere} GROUP BY 1, 2`,
        this.prisma.$queryRaw<PersonNumbers[]>`
          SELECT user_id AS "userId", count(DISTINCT lead_id)::int AS numbers
          FROM lead_calls WHERE ${callsWhere} GROUP BY 1`,
        this.prisma.$queryRaw<{ numbers: number }[]>`
          SELECT count(DISTINCT lead_id)::int AS numbers
          FROM lead_calls WHERE ${callsWhere}`,
        this.prisma.$queryRaw<OutcomeCount[]>`
          SELECT user_id AS "userId", outcome, count(*)::int AS count
          FROM lead_calls WHERE ${callsWhere} GROUP BY 1, 2`,
        // A player from before the call is nobody's registration.
        this.prisma.$queryRaw<DayCredit[]>`
          SELECT ${localDay('registered_at')} AS day, credited_to_id AS "userId",
                 count(*)::int AS count
          FROM leads
          WHERE organization_id = ${organizationId}::uuid AND deleted_at IS NULL
            AND already_registered = false AND ${within('registered_at')} ${credited}
          GROUP BY 1, 2`,
        this.prisma.$queryRaw<DayCredit[]>`
          SELECT ${localDay('deposited_at')} AS day, credited_to_id AS "userId",
                 count(*)::int AS count
          FROM leads
          WHERE organization_id = ${organizationId}::uuid AND deleted_at IS NULL
            AND ${within('deposited_at')} ${credited}
          GROUP BY 1, 2`,
        // Money paid in during the period by players counted for someone.
        this.prisma.$queryRaw<PersonAmount[]>`
          SELECT l.credited_to_id AS "userId", sum(d.amount)::text AS amount
          FROM lead_deposits d JOIN leads l ON l.id = d.lead_id
          WHERE l.organization_id = ${organizationId}::uuid AND l.deleted_at IS NULL
            AND ${within('d.occurred_at')}
            ${userId ? Prisma.sql`AND l.credited_to_id = ${userId}::uuid` : Prisma.sql`AND l.credited_to_id IS NOT NULL`}
          GROUP BY 1`,
      ]);
    return {
      calls,
      numbers,
      reached: reached[0]?.numbers ?? 0,
      outcomes,
      registered,
      deposited,
      amounts: amounts ?? [],
    };
  }
}
