import {
  BadRequestException,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '@/modules/audit/audit.service';
import { PrismaService } from '@/prisma/prisma.service';
import { RedisService } from '@/redis/redis.service';
import { AuthUser } from '@/types/auth-user.interface';
import { LeadScheduleDto } from './dto/lead.dto';
import { TEAMS, Team } from './lead-teams';
import { LeadsService, POOL_ORDER } from './leads.service';

const CHECK_EVERY_MS = 5 * 60 * 1000;
const LOCK_KEY = 'leads:schedule:lock';
/** The team works East Africa Time, which has no summer time. */
const ZONE_OFFSET_MS = 3 * 60 * 60 * 1000;
const SETTINGS_KEY = 'leadSchedules';
/** Where the single schedule lived before each team had its own. */
const LEGACY_SETTINGS_KEY = 'leadSchedule';
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Whether a date such as 2026-12-13 falls on a Sunday. */
export function isSunday(date: string): boolean {
  return new Date(`${date}T00:00:00Z`).getUTCDay() === 0;
}

/**
 * The dates a schedule may be saved with. A date already saved earlier this
 * month stays (it shows what was handed out). A newly chosen one must be a
 * real day of the current month, today or later, and not a Sunday.
 */
export function checkDates(
  chosen: string[],
  saved: string[],
  now: Date,
): string[] {
  const { day: today } = localNow(now);
  const month = today.slice(0, 7);
  const refuse = (message: string) =>
    new BadRequestException({ code: 'HAND_OUT_DATE_INVALID', message });

  const dates = [...new Set(chosen)].sort();
  for (const date of dates) {
    const parsed = new Date(`${date}T00:00:00Z`);
    const real =
      DATE.test(date) &&
      !Number.isNaN(parsed.getTime()) &&
      parsed.toISOString().slice(0, 10) === date;
    if (!real || !date.startsWith(month)) {
      throw refuse('Choose days in the current month');
    }
    if (saved.includes(date)) continue;
    if (date < today) {
      throw refuse('A day that has passed cannot be given numbers');
    }
    if (isSunday(date)) throw refuse('Sunday cannot be a hand-out day');
  }
  return dates;
}

export interface LeadScheduleRun {
  /** The day it ran for, East Africa Time: 2026-12-04. */
  day: string;
  at: string;
  assigned: number;
  people: number;
  /** True when the pool ran out before everyone had their share. */
  short: boolean;
}

/** A due hand-out that could give nothing, and why. It is tried again. */
export interface LeadScheduleTry {
  day: string;
  at: string;
  /** NO_PEOPLE: nobody active in the team. NO_NUMBERS: its pool is empty. */
  reason: 'NO_PEOPLE' | 'NO_NUMBERS';
}

export interface LeadSchedule {
  enabled: boolean;
  /** Numbers each telemarketer gets on a hand-out day. */
  perPerson: number;
  /** When the hand-out happens, East Africa Time: 08:00. */
  time: string;
  /**
   * The days it runs on, each a real date in East Africa Time: 2026-12-15.
   * They are picked from the current month's calendar; a day that has passed
   * or a Sunday cannot be picked.
   */
  dates: string[];
  /**
   * ADD gives everyone `perPerson` new numbers. TOP_UP only fills each person
   * back up to `perPerson` numbers they have not rung yet.
   */
  mode: 'ADD' | 'TOP_UP';
  updatedById: string | null;
  lastRun: LeadScheduleRun | null;
  /** Set while today's hand-out is waiting for people or numbers. */
  lastTry?: LeadScheduleTry | null;
}

const DEFAULTS: LeadSchedule = {
  enabled: false,
  perPerson: 50,
  time: '08:00',
  dates: [],
  mode: 'ADD',
  updatedById: null,
  lastRun: null,
};

/**
 * One team's schedule. Each team has its own; the schedule saved before the
 * teams existed is Acquisition's.
 */
function read(settings: Prisma.JsonValue | null, team: Team): LeadSchedule {
  const all =
    settings && typeof settings === 'object' && !Array.isArray(settings)
      ? settings
      : {};
  const perTeam = all[SETTINGS_KEY] as
    Partial<Record<Team, Partial<LeadSchedule>>> | undefined;
  const stored =
    perTeam?.[team] ??
    (team === 'ACQUISITION'
      ? (all[LEGACY_SETTINGS_KEY] as Partial<LeadSchedule> | undefined)
      : undefined);
  const schedule = { ...DEFAULTS, ...(stored ?? {}) };
  // Older schedules kept days of the week, or dates as bare numbers. Neither
  // is a real date, so they count as nothing chosen.
  const dates = Array.isArray(schedule.dates)
    ? schedule.dates.filter(
        (date): date is string => typeof date === 'string' && DATE.test(date),
      )
    : [];
  return {
    enabled: schedule.enabled,
    perPerson: schedule.perPerson,
    time: schedule.time,
    dates,
    mode: schedule.mode,
    updatedById: schedule.updatedById,
    lastRun: schedule.lastRun,
    lastTry: schedule.lastTry ?? null,
  };
}

/**
 * When the next hand-out happens, East Africa Time, or null when none is
 * coming: the first chosen day from today on that has not been done.
 */
export function nextHandOut(
  schedule: LeadSchedule,
  now: Date,
): { day: string; time: string } | null {
  if (!schedule.enabled) return null;
  const { day: today } = localNow(now);
  const day = [...schedule.dates]
    .sort()
    .find(
      (date) =>
        date >= today && !isSunday(date) && schedule.lastRun?.day !== date,
    );
  return day ? { day, time: schedule.time } : null;
}

/** Today's day, date of the month, weekday (1 Monday – 7 Sunday) and clock time in Nairobi. */
export function localNow(now: Date) {
  const local = new Date(now.getTime() + ZONE_OFFSET_MS);
  return {
    day: local.toISOString().slice(0, 10),
    date: local.getUTCDate(),
    weekday: local.getUTCDay() || 7,
    time: local.toISOString().slice(11, 16),
  };
}

/** Whether a hand-out is owed right now: switched on, today is a chosen date, past the time, not done today. */
export function isDue(schedule: LeadSchedule, now: Date): boolean {
  const { day, time } = localNow(now);
  return (
    schedule.enabled &&
    schedule.dates.includes(day) &&
    !isSunday(day) &&
    time >= schedule.time &&
    schedule.lastRun?.day !== day
  );
}

/**
 * Shares `available` numbers between people who each want `wants[i]`. When
 * there are not enough, they go round one at a time so nobody is left out.
 */
export function share(wants: number[], available: number): number[] {
  const given = wants.map(() => 0);
  let left = available;
  while (left > 0) {
    let handed = false;
    for (let index = 0; index < wants.length && left > 0; index++) {
      if (given[index] < wants[index]) {
        given[index]++;
        left--;
        handed = true;
      }
    }
    if (!handed) break;
  }
  return given;
}

/**
 * The hand-out: on the dates chosen from the current month's calendar, at a
 * chosen time, every active
 * telemarketer is given numbers from the unassigned pool, oldest first. The
 * Lead Telemarketer uploads once and the pool is worked down day by day.
 */
@Injectable()
export class LeadScheduleService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LeadScheduleService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly audit: AuditService,
    private readonly leads: LeadsService,
  ) {}

  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setTimeout(() => void this.loop(), 30_000);
  }

  onModuleDestroy(): void {
    if (this.timer) clearTimeout(this.timer);
  }

  private async loop(): Promise<void> {
    try {
      await this.runDue();
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown error';
      this.logger.warn(`Daily hand-out failed: ${reason}`);
    } finally {
      this.timer = setTimeout(() => void this.loop(), CHECK_EVERY_MS);
    }
  }

  /** The schedule, with what is needed to judge it: pool size and team size. */
  async get(user: AuthUser, team: Team = 'ACQUISITION') {
    const organizationId = user.organizationId;
    const [organization, unassigned, people, pools] = await Promise.all([
      this.prisma.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: { settings: true },
      }),
      this.prisma.lead.count({
        // The team's own pool: numbers of its category nobody holds.
        where: {
          organizationId,
          deletedAt: null,
          assignedToId: null,
          category: team,
        },
      }),
      this.activeTelemarketers(organizationId, team),
      this.prisma.lead.groupBy({
        by: ['category'],
        where: { organizationId, deletedAt: null, assignedToId: null },
        _count: { _all: true },
      }),
    ]);
    const schedule = read(organization.settings, team);
    return {
      team,
      ...schedule,
      /** The day and time of the next hand-out, or null when none is set. */
      next: nextHandOut(schedule, new Date()),
      /**
       * Unassigned numbers waiting in the other teams' pools: this team's
       * hand-out never takes them.
       */
      otherPools: pools
        .filter(
          (row) =>
            row.category !== team &&
            // An active player is nobody's to call: it is never handed out.
            (TEAMS as readonly string[]).includes(row.category) &&
            row._count._all > 0,
        )
        .map((row) => ({ team: row.category, unassigned: row._count._all })),
      /** Today in East Africa Time, so the calendar agrees with the server. */
      today: localNow(new Date()).day,
      unassigned,
      telemarketers: people.length,
    };
  }

  async update(
    dto: LeadScheduleDto,
    user: AuthUser,
    team: Team = 'ACQUISITION',
    now = new Date(),
  ) {
    const organizationId = user.organizationId;
    await this.prisma.$transaction(async (tx) => {
      const organization = await tx.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: { settings: true },
      });
      const current = read(organization.settings, team);
      const dates = checkDates(dto.dates, current.dates, now);
      const today = localNow(now).day;
      if (dto.enabled && !dates.some((date) => date >= today)) {
        throw new BadRequestException({
          code: 'HAND_OUT_DATE_INVALID',
          message: 'Choose at least one day that has not passed',
        });
      }
      const next: LeadSchedule = {
        ...current,
        enabled: dto.enabled,
        perPerson: dto.perPerson,
        time: dto.time,
        dates,
        mode: dto.mode,
        updatedById: user.userId,
        lastTry: null,
      };
      await this.save(tx, organizationId, organization.settings, team, next);
      await this.audit.log(
        {
          organizationId,
          actorId: user.userId,
          action: 'lead.schedule_updated',
          category: 'lead',
          targetType: 'organization',
          targetId: organizationId,
          correlationId: user.requestId,
          metadata: {
            team,
            enabled: next.enabled,
            perPerson: next.perPerson,
            time: next.time,
            dates: next.dates,
            mode: next.mode,
          },
        },
        tx,
      );
    });
    return this.get(user, team);
  }

  /** Runs every company's hand-out that is owed. One process at a time. */
  async runDue(now = new Date()): Promise<number> {
    const locked = await this.redis
      .getClient()
      .set(LOCK_KEY, '1', 'EX', 240, 'NX');
    if (!locked) return 0;
    try {
      const organizations = await this.prisma.organization.findMany({
        where: { settings: { not: Prisma.DbNull } },
        select: { id: true, settings: true },
      });
      let ran = 0;
      for (const organization of organizations) {
        for (const team of TEAMS) {
          if (!isDue(read(organization.settings, team), now)) continue;
          const run = await this.handOut(organization.id, now, team);
          if (run) {
            ran++;
            this.logger.log(
              `Hand-out (${team}): ${run.assigned} numbers to ${run.people} telemarketers`,
            );
          }
        }
      }
      return ran;
    } finally {
      await this.redis.del(LOCK_KEY);
    }
  }

  /** One company's hand-out for today. Returns null if it turned out not to be owed. */
  async handOut(
    organizationId: string,
    now: Date,
    teamName: Team = 'ACQUISITION',
  ) {
    const team = await this.activeTelemarketers(organizationId, teamName);

    return this.prisma.$transaction(async (tx) => {
      const organization = await tx.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: { settings: true },
      });
      const schedule = read(organization.settings, teamName);
      if (!isDue(schedule, now)) return null;

      let wants = team.map(() => schedule.perPerson);
      if (schedule.mode === 'TOP_UP' && team.length) {
        const waiting = await tx.lead.groupBy({
          by: ['assignedToId'],
          where: {
            organizationId,
            deletedAt: null,
            callCount: 0,
            assignedToId: { in: team.map((member) => member.id) },
          },
          _count: { _all: true },
        });
        wants = team.map((member) => {
          const has =
            waiting.find((row) => row.assignedToId === member.id)?._count
              ._all ?? 0;
          return Math.max(0, schedule.perPerson - has);
        });
      }

      const wanted = wants.reduce((total, want) => total + want, 0);
      const pool = wanted
        ? await tx.lead.findMany({
            // Only numbers of the team's own category: Acquisition never
            // gets a player, Conversion only players yet to deposit.
            where: {
              organizationId,
              deletedAt: null,
              assignedToId: null,
              category: teamName,
            },
            select: { id: true },
            orderBy: POOL_ORDER,
            take: wanted,
          })
        : [];
      // Nothing can be given: nobody in the team, or its pool is empty. The
      // day is not used up. It is tried again every few minutes, so numbers
      // uploaded or people added later today still get their hand-out.
      const reason = !team.length
        ? ('NO_PEOPLE' as const)
        : wanted > 0 && !pool.length
          ? ('NO_NUMBERS' as const)
          : null;
      if (reason) {
        const day = localNow(now).day;
        if (
          schedule.lastTry?.day !== day ||
          schedule.lastTry.reason !== reason
        ) {
          await this.save(tx, organizationId, organization.settings, teamName, {
            ...schedule,
            lastTry: { day, at: now.toISOString(), reason },
          });
        }
        return null;
      }
      const given = share(wants, pool.length);
      // The schedule acts for whoever set it; the history needs a name.
      const actorId = schedule.updatedById;

      let cursor = 0;
      for (let index = 0; index < team.length; index++) {
        const ids = pool
          .slice(cursor, cursor + given[index])
          .map((lead) => lead.id);
        cursor += given[index];
        if (!ids.length || !actorId) continue;
        await tx.lead.updateMany({
          where: { id: { in: ids } },
          data: { assignedToId: team[index].id, assignedAt: now },
        });
        await tx.leadAssignment.createMany({
          data: ids.map((leadId) => ({
            organizationId,
            leadId,
            fromUserId: null,
            toUserId: team[index].id,
            assignedById: actorId,
          })),
        });
        await this.audit.log(
          {
            organizationId,
            actorId,
            action: 'lead.assigned',
            category: 'lead',
            targetType: 'user',
            targetId: team[index].id,
            metadata: { count: ids.length, scheduled: true, team: teamName },
          },
          tx,
        );
      }

      const lastRun: LeadScheduleRun = {
        day: localNow(now).day,
        at: now.toISOString(),
        assigned: actorId ? cursor : 0,
        people: actorId ? given.filter((count) => count > 0).length : 0,
        short: pool.length < wanted,
      };
      await this.save(tx, organizationId, organization.settings, teamName, {
        ...schedule,
        lastRun,
        lastTry: null,
      });
      return lastRun;
    });
  }

  /** People who are working: a telemarketer whose account is active. */
  private async activeTelemarketers(organizationId: string, team: Team) {
    const members = await this.leads.telemarketers(organizationId);
    return members.filter(
      (member) => member.status === 'ACTIVE' && member.team === team,
    );
  }

  private async save(
    tx: Prisma.TransactionClient,
    organizationId: string,
    settings: Prisma.JsonValue | null,
    team: Team,
    schedule: LeadSchedule,
  ) {
    const current =
      settings && typeof settings === 'object' && !Array.isArray(settings)
        ? settings
        : {};
    await tx.organization.update({
      where: { id: organizationId },
      data: {
        settings: {
          ...current,
          [SETTINGS_KEY]: {
            ...((current as Record<string, unknown>)[SETTINGS_KEY] as
              Record<string, unknown> | undefined),
            [team]: schedule,
          },
        } as unknown as Prisma.InputJsonValue,
      },
    });
  }
}
