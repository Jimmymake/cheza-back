import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LeadCategory } from '@prisma/client';
import { AuditService } from '@/modules/audit/audit.service';
import { PrismaService } from '@/prisma/prisma.service';
import { AuthUser } from '@/types/auth-user.interface';
import { LeadTeamSettingsDto, MoveLeadsDto } from './dto/lead.dto';
import {
  DEFAULT_QUIET_DAYS,
  TEAMS,
  Team,
  quietDaysOf,
  teamsOf,
  withQuietDays,
} from './lead-teams';
import { LeadsService } from './leads.service';

/**
 * Keeps every number in the right team. After each ChezaScore check the
 * numbers are sorted again: someone who registered leaves Acquisition for
 * Conversion, a first deposit makes them Active, and a player who goes quiet
 * lands in Retention. A number that changes team leaves the list of whoever
 * held it and waits in its new team's pool.
 */
@Injectable()
export class LeadTeamsService {
  private readonly logger = new Logger(LeadTeamsService.name);
  private readonly allPlayers: boolean;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly leads: LeadsService,
    configService: ConfigService,
  ) {
    this.allPlayers =
      configService.get<boolean>('platform.allPlayers') ?? false;
  }

  /** The teams as they stand: who is in each, and how many numbers wait. */
  async overview(user: AuthUser) {
    const organizationId = user.organizationId;
    const [organization, members, counts, checking] = await Promise.all([
      this.prisma.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: { settings: true },
      }),
      this.leads.telemarketers(organizationId),
      this.prisma.lead.groupBy({
        by: ['category', 'assignedToId'],
        where: { organizationId, deletedAt: null },
        _count: { _all: true },
      }),
      this.prisma.lead.count({
        where: { organizationId, deletedAt: null, platformCheckedAt: null },
      }),
    ]);
    const active = members.filter((member) => member.status === 'ACTIVE');
    const count = (category: LeadCategory, assigned?: boolean) =>
      counts
        .filter(
          (row) =>
            row.category === category &&
            (assigned === undefined ||
              (row.assignedToId !== null) === assigned),
        )
        .reduce((total, row) => total + row._count._all, 0);

    return {
      quietDays: quietDaysOf(organization.settings),
      /** PLATFORM_ALL_PLAYERS: false means only uploaded numbers are sorted. */
      allPlayers: this.allPlayers,
      /** Uploaded numbers ChezaScore has not been asked about yet. */
      checking,
      active: count('ACTIVE'),
      teams: TEAMS.map((team) => ({
        team,
        people: active.filter((member) => member.team === team).length,
        total: count(team),
        /** Waiting to be given to someone in the team. */
        pool: count(team, false),
      })),
    };
  }

  /** How long without a deposit makes a player "gone quiet". The Super Admin's choice. */
  async updateSettings(dto: LeadTeamSettingsDto, user: AuthUser) {
    if (!user.roles.includes('SUPER_ADMIN')) {
      throw new ForbiddenException({
        code: 'SUPER_ADMIN_ONLY',
        message: 'Only the Super Admin can change this',
      });
    }
    const organizationId = user.organizationId;
    await this.prisma.$transaction(async (tx) => {
      const organization = await tx.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: { settings: true },
      });
      await tx.organization.update({
        where: { id: organizationId },
        data: { settings: withQuietDays(organization.settings, dto.quietDays) },
      });
      await this.audit.log(
        {
          organizationId,
          actorId: user.userId,
          action: 'lead.teams_settings_updated',
          category: 'lead',
          targetType: 'organization',
          targetId: organizationId,
          correlationId: user.requestId,
          metadata: { quietDays: dto.quietDays },
        },
        tx,
      );
    });
    // Players move between Active and Retention under the new rule at once.
    await this.sync();
    return this.overview(user);
  }

  /**
   * Puts numbers in a category by hand. They stay there (the system no
   * longer sorts them) until moved again with `AUTO`, which hands them back
   * to the system. Either way they return to the pool.
   */
  async move(dto: MoveLeadsDto, user: AuthUser) {
    const organizationId = user.organizationId;
    const auto = dto.category === 'AUTO';
    const moved = await this.prisma.$transaction(async (tx) => {
      const result = await tx.lead.updateMany({
        where: { organizationId, deletedAt: null, id: { in: dto.leadIds } },
        data: {
          ...(auto ? {} : { category: dto.category as LeadCategory }),
          categoryPinned: !auto,
          assignedToId: null,
          assignedAt: null,
        },
      });
      await this.audit.log(
        {
          organizationId,
          actorId: user.userId,
          action: 'lead.category_moved',
          category: 'lead',
          targetType: 'organization',
          targetId: organizationId,
          correlationId: user.requestId,
          metadata: { count: result.count, category: dto.category },
        },
        tx,
      );
      return result.count;
    });
    if (auto) await this.sync();
    return { moved };
  }

  /**
   * Sorts every company's numbers again. Returns how many changed category
   * and how many left someone's list because they belong to another team.
   */
  async sync(now = new Date()): Promise<{ moved: number; returned: number }> {
    // 1. The latest deposit of each number's owner, from the players' record.
    await this.prisma.$executeRaw`
      UPDATE leads l
      SET last_deposit_at = p.last_deposit_at
      FROM player_deposits p
      WHERE p.phone_hash = encode(sha256(convert_to(l.phone, 'UTF8')), 'hex')
        AND l.deleted_at IS NULL
        AND (l.last_deposit_at IS NULL OR l.last_deposit_at < p.last_deposit_at)`;

    // 2. The category that follows from the facts, unless placed by hand. A
    //    number that changes category goes back to the pool of its new team.
    const moved = await this.prisma.$executeRaw`
      UPDATE leads l
      SET category = c.next,
          assigned_to_id = NULL,
          assigned_at = NULL,
          updated_at = now()
      FROM (
        SELECT l2.id,
               (CASE
                  WHEN l2.last_deposit_at IS NOT NULL
                       AND l2.last_deposit_at < ${now}::timestamp - make_interval(days =>
                         COALESCE((o.settings -> 'leadTeams' ->> 'quietDays')::int, ${DEFAULT_QUIET_DAYS}::int))
                    THEN 'RETENTION'
                  WHEN l2.last_deposit_at IS NOT NULL THEN 'ACTIVE'
                  WHEN l2.registered_at IS NOT NULL THEN 'CONVERSION'
                  ELSE 'ACQUISITION'
                END)::"LeadCategory" AS next
        FROM leads l2
        JOIN organizations o ON o.id = l2.organization_id
        WHERE l2.deleted_at IS NULL AND l2.category_pinned = false
      ) c
      WHERE c.id = l.id AND l.category <> c.next`;

    // 3. Nobody keeps a number of another team: that also covers a person
    //    whom the Super Admin moved to a different team.
    const holders = await this.prisma.lead.groupBy({
      by: ['organizationId', 'assignedToId'],
      where: { deletedAt: null, assignedToId: { not: null } },
    });
    let returned = 0;
    for (const organizationId of new Set(
      holders.map((holder) => holder.organizationId),
    )) {
      const userIds = holders
        .filter((holder) => holder.organizationId === organizationId)
        .map((holder) => holder.assignedToId as string);
      const teams = await teamsOf(this.prisma, organizationId, userIds);
      for (const [userId, team] of teams) {
        const result = await this.prisma.lead.updateMany({
          where: {
            organizationId,
            deletedAt: null,
            assignedToId: userId,
            category: { not: team },
          },
          data: { assignedToId: null, assignedAt: null },
        });
        returned += result.count;
      }
    }

    if (moved || returned) {
      this.logger.log(
        `Teams: ${moved} numbers changed category, ${returned} went back to a pool`,
      );
    }
    return { moved, returned };
  }
}

export type { Team };
