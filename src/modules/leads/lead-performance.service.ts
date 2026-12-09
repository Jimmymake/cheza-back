import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CallOutcome, Prisma } from '@prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { AuthUser } from '@/types/auth-user.interface';
import { PerformanceQueryDto } from './dto/lead.dto';
import { countFromOf } from './lead-teams';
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
  /** Since the person joined the team they are in now. */
  own: boolean;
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
  own: boolean;
  amount: string;
}
interface DayCredit {
  day: string;
  userId: string;
  own: boolean;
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
    const organizationId = user.organizationId;
    const countFrom = await this.countFrom(organizationId);
    const range = this.range(query, countFrom);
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

    // A person's row holds their own record: since they joined their team.
    const own = {
      calls: rows.calls.filter((row) => row.own),
      registered: rows.registered.filter((row) => row.own),
      deposited: rows.deposited.filter((row) => row.own),
      amounts: rows.amounts.filter((row) => row.own),
    };
    const people = [...members, ...former].map((person) => {
      const calls = own.calls.filter((row) => row.userId === person.id);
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
        registered: sum(own.registered, person.id, (row) => row.count),
        deposited: sum(own.deposited, person.id, (row) => row.count),
        depositAmount: money(
          own.amounts.filter((row) => row.userId === person.id),
        ),
      };
    });

    const days = this.days(range, rows);
    return {
      from: range.from,
      to: range.to,
      timeZone: REPORT_TIME_ZONE,
      /** When the figures were last reset; nothing from before is counted. */
      countFrom,
      totals: {
        ...this.totals(days, rows.reached),
        depositAmount: money(rows.amounts),
      },
      days,
      weeks: tallyWeeks(days),
      people,
    };
  }

  /** The caller's own work over the period. */
  mine(query: PerformanceQueryDto, user: AuthUser) {
    return this.person(user.userId, query, user);
  }

  /** One person's work over the period. */
  async person(userId: string, query: PerformanceQueryDto, user: AuthUser) {
    const organizationId = user.organizationId;
    const countFrom = await this.countFrom(organizationId);
    const range = this.range(query, countFrom);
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

    const [placed] = await this.prisma.telemarketerTeam.findMany({
      where: { organizationId, userId },
      select: { team: true, since: true },
    });
    return {
      person,
      /** Their team, and since when their record counts (null: from the start). */
      team: placed?.team ?? null,
      since: placed && placed.since.getTime() > 0 ? placed.since : null,
      from: range.from,
      to: range.to,
      timeZone: REPORT_TIME_ZONE,
      /** When the figures were last reset; nothing from before is counted. */
      countFrom,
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

  /** The moment the Super Admin last reset the figures, if ever. */
  private async countFrom(organizationId: string): Promise<Date | null> {
    const organization = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { settings: true },
    });
    return countFromOf(organization?.settings ?? null);
  }

  private range(
    query: PerformanceQueryDto,
    countFrom: Date | null = null,
  ): Range {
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
      // After a reset nothing from before it is counted.
      start: dbTime(Math.max(first - shift, countFrom?.getTime() ?? 0)),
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

    // "Own" is what counts as a person's own record: since they joined the
    // team they are in now. Someone who changed team starts again; what
    // they did before still shows in the company's totals.
    const ownCall = Prisma.sql`(t.user_id IS NULL OR k.called_at >= t.since)`;
    const ownCredit = Prisma.sql`(t.user_id IS NULL OR (c.team = t.team AND c.occurred_at >= t.since))`;
    const calls = Prisma.sql`
      FROM lead_calls k
      LEFT JOIN telemarketer_teams t
        ON t.organization_id = k.organization_id AND t.user_id = k.user_id
      WHERE k.organization_id = ${organizationId}::uuid AND ${within('k.called_at')}
        ${userId ? Prisma.sql`AND k.user_id = ${userId}::uuid AND ${ownCall}` : Prisma.empty}`;
    const credits = (kind: 'REGISTRATION' | 'DEPOSIT') => Prisma.sql`
      FROM lead_credits c
      JOIN leads l ON l.id = c.lead_id AND l.deleted_at IS NULL
      LEFT JOIN telemarketer_teams t
        ON t.organization_id = c.organization_id AND t.user_id = c.user_id
      WHERE c.organization_id = ${organizationId}::uuid
        AND c.kind = ${kind}::"LeadCreditKind" AND ${within('c.occurred_at')}
        ${userId ? Prisma.sql`AND c.user_id = ${userId}::uuid AND ${ownCredit}` : Prisma.empty}`;

    const [
      callRows,
      numbers,
      reached,
      outcomes,
      registered,
      deposited,
      amounts,
    ] = await Promise.all([
      this.prisma.$queryRaw<DayCalls[]>`
          SELECT ${localDay('k.called_at')} AS day, k.user_id AS "userId",
                 ${ownCall} AS own,
                 count(*)::int AS calls, count(DISTINCT k.lead_id)::int AS numbers
          ${calls} GROUP BY 1, 2, 3`,
      this.prisma.$queryRaw<PersonNumbers[]>`
          SELECT k.user_id AS "userId", count(DISTINCT k.lead_id)::int AS numbers
          ${calls} AND ${ownCall} GROUP BY 1`,
      this.prisma.$queryRaw<{ numbers: number }[]>`
          SELECT count(DISTINCT k.lead_id)::int AS numbers ${calls}`,
      this.prisma.$queryRaw<OutcomeCount[]>`
          SELECT k.user_id AS "userId", k.outcome, count(*)::int AS count
          ${calls} AND ${ownCall} GROUP BY 1, 2`,
      // Registrations brought in, each counted once.
      this.prisma.$queryRaw<DayCredit[]>`
          SELECT ${localDay('c.occurred_at')} AS day, c.user_id AS "userId",
                 ${ownCredit} AS own, count(*)::int AS count
          ${credits('REGISTRATION')} GROUP BY 1, 2, 3`,
      // Players who paid in: the day of the first deposit that counted for
      // the person, so a player who deposits on many days counts once.
      this.prisma.$queryRaw<DayCredit[]>`
          SELECT ${localDay('c.occurred_at')} AS day, c.user_id AS "userId",
                 ${ownCredit} AS own, count(*)::int AS count
          ${credits('DEPOSIT')}
            AND NOT EXISTS (
              SELECT 1 FROM lead_credits e
              WHERE e.lead_id = c.lead_id AND e.kind = 'DEPOSIT'
                AND e.user_id = c.user_id AND e.team = c.team
                AND (e.occurred_at < c.occurred_at
                     OR (e.occurred_at = c.occurred_at AND e.key < c.key)))
          GROUP BY 1, 2, 3`,
      // Money paid in during the period; every deposit has one owner.
      this.prisma.$queryRaw<PersonAmount[]>`
          SELECT c.user_id AS "userId", ${ownCredit} AS own,
                 sum(c.amount)::text AS amount
          ${credits('DEPOSIT')} GROUP BY 1, 2`,
    ]);
    return {
      calls: callRows,
      numbers,
      reached: reached[0]?.numbers ?? 0,
      outcomes,
      registered,
      deposited,
      amounts: amounts ?? [],
    };
  }
}
