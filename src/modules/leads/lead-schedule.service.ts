import {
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
import { LeadsService, POOL_ORDER } from './leads.service';

const CHECK_EVERY_MS = 5 * 60 * 1000;
const LOCK_KEY = 'leads:schedule:lock';
/** The team works East Africa Time, which has no summer time. */
const ZONE_OFFSET_MS = 3 * 60 * 60 * 1000;
const SETTINGS_KEY = 'leadSchedule';

export interface LeadScheduleRun {
  /** The day it ran for, East Africa Time: 2026-12-04. */
  day: string;
  at: string;
  assigned: number;
  people: number;
  /** True when the pool ran out before everyone had their share. */
  short: boolean;
}

export interface LeadSchedule {
  enabled: boolean;
  /** Numbers each telemarketer gets on a hand-out day. */
  perPerson: number;
  /** When the hand-out happens, East Africa Time: 08:00. */
  time: string;
  /** Days it runs on: 1 is Monday, 7 is Sunday. */
  days: number[];
  /**
   * ADD gives everyone `perPerson` new numbers. TOP_UP only fills each person
   * back up to `perPerson` numbers they have not rung yet.
   */
  mode: 'ADD' | 'TOP_UP';
  updatedById: string | null;
  lastRun: LeadScheduleRun | null;
}

const DEFAULTS: LeadSchedule = {
  enabled: false,
  perPerson: 50,
  time: '08:00',
  days: [1, 2, 3, 4, 5, 6],
  mode: 'ADD',
  updatedById: null,
  lastRun: null,
};

function read(settings: Prisma.JsonValue | null): LeadSchedule {
  const stored =
    settings && typeof settings === 'object' && !Array.isArray(settings)
      ? (settings[SETTINGS_KEY] as Partial<LeadSchedule> | undefined)
      : undefined;
  return { ...DEFAULTS, ...(stored ?? {}) };
}

/** Today's date, weekday (1 Monday – 7 Sunday) and clock time in Nairobi. */
export function localNow(now: Date) {
  const local = new Date(now.getTime() + ZONE_OFFSET_MS);
  return {
    day: local.toISOString().slice(0, 10),
    weekday: local.getUTCDay() || 7,
    time: local.toISOString().slice(11, 16),
  };
}

/** Whether a hand-out is owed right now: switched on, a chosen day, past the time, not done today. */
export function isDue(schedule: LeadSchedule, now: Date): boolean {
  const { day, weekday, time } = localNow(now);
  return (
    schedule.enabled &&
    schedule.days.includes(weekday) &&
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
 * The daily hand-out: on chosen days, at a chosen time, every active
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
  async get(user: AuthUser) {
    const organizationId = user.organizationId;
    const [organization, unassigned, team] = await Promise.all([
      this.prisma.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: { settings: true },
      }),
      this.prisma.lead.count({
        // Only numbers that can be handed out: a player never is.
        where: {
          organizationId,
          deletedAt: null,
          assignedToId: null,
          registeredAt: null,
        },
      }),
      this.activeTelemarketers(organizationId),
    ]);
    return {
      ...read(organization.settings),
      unassigned,
      telemarketers: team.length,
    };
  }

  async update(dto: LeadScheduleDto, user: AuthUser) {
    const organizationId = user.organizationId;
    await this.prisma.$transaction(async (tx) => {
      const organization = await tx.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: { settings: true },
      });
      const next: LeadSchedule = {
        ...read(organization.settings),
        enabled: dto.enabled,
        perPerson: dto.perPerson,
        time: dto.time,
        days: [...new Set(dto.days)].sort(),
        mode: dto.mode,
        updatedById: user.userId,
      };
      await this.save(tx, organizationId, organization.settings, next);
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
            enabled: next.enabled,
            perPerson: next.perPerson,
            time: next.time,
            days: next.days,
            mode: next.mode,
          },
        },
        tx,
      );
    });
    return this.get(user);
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
        if (!isDue(read(organization.settings), now)) continue;
        const run = await this.handOut(organization.id, now);
        if (run) {
          ran++;
          this.logger.log(
            `Daily hand-out: ${run.assigned} numbers to ${run.people} telemarketers`,
          );
        }
      }
      return ran;
    } finally {
      await this.redis.del(LOCK_KEY);
    }
  }

  /** One company's hand-out for today. Returns null if it turned out not to be owed. */
  async handOut(organizationId: string, now: Date) {
    const team = await this.activeTelemarketers(organizationId);

    return this.prisma.$transaction(async (tx) => {
      const organization = await tx.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: { settings: true },
      });
      const schedule = read(organization.settings);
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
            // A number already registered on ChezaScore is never handed out.
            where: {
              organizationId,
              deletedAt: null,
              assignedToId: null,
              registeredAt: null,
            },
            select: { id: true },
            orderBy: POOL_ORDER,
            take: wanted,
          })
        : [];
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
            metadata: { count: ids.length, scheduled: true },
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
      await this.save(tx, organizationId, organization.settings, {
        ...schedule,
        lastRun,
      });
      return lastRun;
    });
  }

  /** People who are working: a telemarketer whose account is active. */
  private async activeTelemarketers(organizationId: string) {
    const members = await this.leads.telemarketers(organizationId);
    return members.filter((member) => member.status === 'ACTIVE');
  }

  private async save(
    tx: Prisma.TransactionClient,
    organizationId: string,
    settings: Prisma.JsonValue | null,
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
          [SETTINGS_KEY]: schedule,
        } as unknown as Prisma.InputJsonValue,
      },
    });
  }
}
