import { LeadCategory, Prisma, PrismaClient } from '@prisma/client';
import { sha256 } from '@/common/utils/crypto';

/**
 * The telemarketing teams. Each works the numbers of one category:
 * Acquisition calls people who are not ChezaScore players yet, Conversion
 * calls players who never deposited, Retention calls players who stopped.
 */
export const TEAMS = ['ACQUISITION', 'CONVERSION', 'RETENTION'] as const;
export type Team = (typeof TEAMS)[number];

/** Days without a deposit before a player counts as gone quiet, until the admin sets it. */
export const DEFAULT_QUIET_DAYS = 14;
/**
 * Days a newly registered player stays with Acquisition waiting for a first
 * deposit before the number moves on to Conversion, until the admin sets it.
 */
export const DEFAULT_FIRST_DEPOSIT_DAYS = 7;
const SETTINGS_KEY = 'leadTeams';

export function isTeam(value: unknown): value is Team {
  return TEAMS.includes(value as Team);
}

/**
 * The team a person works in, from the sub-department they are placed in.
 * Someone still in plain Telemarketers works Acquisition, as everyone did
 * before the teams existed.
 */
export function teamFromDepartment(name?: string | null): Team {
  const team = name?.trim().toUpperCase();
  return isTeam(team) ? team : 'ACQUISITION';
}

/** Where a number stands, from what ChezaScore shows about its owner. */
export function categoryFor(
  facts: {
    registeredAt: Date | null;
    lastDepositAt: Date | null;
    /** A telemarketer brought the player in, and the number has not moved on yet. */
    withAcquisition?: boolean;
  },
  quietDays: number,
  now: Date,
  firstDepositDays = DEFAULT_FIRST_DEPOSIT_DAYS,
): LeadCategory {
  const day = 24 * 60 * 60 * 1000;
  if (facts.lastDepositAt) {
    const quietSince = now.getTime() - quietDays * day;
    return facts.lastDepositAt.getTime() < quietSince ? 'RETENTION' : 'ACTIVE';
  }
  if (!facts.registeredAt) return 'ACQUISITION';
  // Whoever brought the player in keeps the number a while, so a first
  // deposit soon after still counts for them.
  const waiting =
    facts.withAcquisition === true &&
    facts.registeredAt.getTime() >= now.getTime() - firstDepositDays * day;
  return waiting ? 'ACQUISITION' : 'CONVERSION';
}

/** The admin's choice of quiet days, kept in the company's settings. */
export function quietDaysOf(settings: Prisma.JsonValue | null): number {
  const stored =
    settings && typeof settings === 'object' && !Array.isArray(settings)
      ? (settings[SETTINGS_KEY] as { quietDays?: unknown } | undefined)
      : undefined;
  const days = Number(stored?.quietDays);
  return Number.isInteger(days) && days >= 1 && days <= 365
    ? days
    : DEFAULT_QUIET_DAYS;
}

/** The admin's choice of days a new player stays with Acquisition. */
export function firstDepositDaysOf(settings: Prisma.JsonValue | null): number {
  const stored =
    settings && typeof settings === 'object' && !Array.isArray(settings)
      ? (settings[SETTINGS_KEY] as { firstDepositDays?: unknown } | undefined)
      : undefined;
  const days = Number(stored?.firstDepositDays);
  return Number.isInteger(days) && days >= 1 && days <= 90
    ? days
    : DEFAULT_FIRST_DEPOSIT_DAYS;
}

/** Saves the days given and keeps the ones left out as they were. */
export function withTeamSettings(
  settings: Prisma.JsonValue | null,
  days: { quietDays?: number; firstDepositDays?: number },
): Prisma.InputJsonValue {
  const current =
    settings && typeof settings === 'object' && !Array.isArray(settings)
      ? settings
      : {};
  return {
    ...current,
    [SETTINGS_KEY]: {
      quietDays: days.quietDays ?? quietDaysOf(settings),
      firstDepositDays: days.firstDepositDays ?? firstDepositDaysOf(settings),
      ...(countFromOf(settings)
        ? { countFrom: countFromOf(settings)!.toISOString() }
        : {}),
    },
  } as unknown as Prisma.InputJsonValue;
}

/**
 * The moment the telemarketers' figures were last reset: Performance and
 * "My results" count nothing from before it. Null when never reset.
 */
export function countFromOf(settings: Prisma.JsonValue | null): Date | null {
  const stored =
    settings && typeof settings === 'object' && !Array.isArray(settings)
      ? (settings[SETTINGS_KEY] as { countFrom?: unknown } | undefined)
      : undefined;
  const time = Date.parse(String(stored?.countFrom ?? ''));
  return Number.isNaN(time) ? null : new Date(time);
}

/** Sets the reset moment, or with null takes it away again. */
export function withCountFrom(
  settings: Prisma.JsonValue | null,
  countFrom: Date | null,
): Prisma.InputJsonValue {
  const current =
    settings && typeof settings === 'object' && !Array.isArray(settings)
      ? settings
      : {};
  return {
    ...current,
    [SETTINGS_KEY]: {
      quietDays: quietDaysOf(settings),
      firstDepositDays: firstDepositDaysOf(settings),
      ...(countFrom ? { countFrom: countFrom.toISOString() } : {}),
    },
  } as unknown as Prisma.InputJsonValue;
}

export function withQuietDays(
  settings: Prisma.JsonValue | null,
  quietDays: number,
): Prisma.InputJsonValue {
  return withTeamSettings(settings, { quietDays });
}

/** How a player is kept in `player_deposits`: never the number itself. */
export function phoneHash(phone: string): string {
  return sha256(phone);
}

/** The team of each of these people. Anyone without a team placement works Acquisition. */
export async function teamsOf(
  prisma: Pick<PrismaClient, 'employee'> | Prisma.TransactionClient,
  organizationId: string,
  userIds: string[],
): Promise<Map<string, Team>> {
  const teams = new Map<string, Team>(
    userIds.map((id) => [id, 'ACQUISITION' as Team]),
  );
  if (!userIds.length) return teams;
  const employees = await prisma.employee.findMany({
    where: { organizationId, userId: { in: userIds }, deletedAt: null },
    select: { userId: true, department: { select: { name: true } } },
  });
  for (const employee of employees) {
    if (employee.userId) {
      teams.set(employee.userId, teamFromDepartment(employee.department?.name));
    }
  }
  return teams;
}

/** A span of time: from `start` up to, not including, `end`. */
export interface Period {
  start: Date;
  end: Date;
}

const EVER: Period = { start: new Date(0), end: new Date('9999-12-31') };

/**
 * The whole days from `from` to `to` (2026-12-10), East Africa Time (UTC+3).
 * With neither given it is all of time, so totals stay cumulative.
 */
export function periodOf(from?: string, to?: string): Period {
  if (!from && !to) return EVER;
  const start = from ? new Date(`${from}T00:00:00+03:00`) : EVER.start;
  const end = to
    ? new Date(new Date(`${to}T00:00:00+03:00`).getTime() + 24 * 60 * 60 * 1000)
    : EVER.end;
  return { start, end };
}
