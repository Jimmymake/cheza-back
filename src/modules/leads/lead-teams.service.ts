import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LeadCategory } from '@prisma/client';
import { AuditService } from '@/modules/audit/audit.service';
import { PrismaService } from '@/prisma/prisma.service';
import { AuthUser } from '@/types/auth-user.interface';
import { LeadTeamSettingsDto, MoveLeadsDto } from './dto/lead.dto';
import {
  DEFAULT_FIRST_DEPOSIT_DAYS,
  DEFAULT_QUIET_DAYS,
  TEAMS,
  Team,
  countFromOf,
  firstDepositDaysOf,
  quietDaysOf,
  teamsOf,
  withCountFrom,
  withTeamSettings,
} from './lead-teams';
import { PlatformDeposit } from './platform-records';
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
      /** Days a new player stays with Acquisition before Conversion. */
      firstDepositDays: firstDepositDaysOf(organization.settings),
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
        data: {
          settings: withTeamSettings(organization.settings, {
            quietDays: dto.quietDays,
            firstDepositDays: dto.firstDepositDays,
          }),
        },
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
          metadata: {
            quietDays: dto.quietDays,
            ...(dto.firstDepositDays
              ? { firstDepositDays: dto.firstDepositDays }
              : {}),
          },
        },
        tx,
      );
    });
    // Players move between Active and Retention under the new rule at once.
    await this.sync();
    return this.overview(user);
  }

  /**
   * Starts everyone's figures again from this moment, or with `reset: false`
   * undoes that. Nothing is deleted: calls, registrations and deposits stay
   * in the database, they are only left out of Performance and "My results".
   */
  async resetFigures(reset: boolean, user: AuthUser) {
    if (!user.roles.includes('SUPER_ADMIN')) {
      throw new ForbiddenException({
        code: 'SUPER_ADMIN_ONLY',
        message: 'Only the Super Admin can reset the figures',
      });
    }
    const organizationId = user.organizationId;
    const countFrom = reset ? new Date() : null;
    await this.prisma.$transaction(async (tx) => {
      const organization = await tx.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: { settings: true },
      });
      await tx.organization.update({
        where: { id: organizationId },
        data: { settings: withCountFrom(organization.settings, countFrom) },
      });
      await this.audit.log(
        {
          organizationId,
          actorId: user.userId,
          action: reset ? 'lead.figures_reset' : 'lead.figures_reset_undone',
          category: 'lead',
          targetType: 'organization',
          targetId: organizationId,
          correlationId: user.requestId,
          metadata: {
            countFrom,
            before: countFromOf(organization.settings),
          },
        },
        tx,
      );
    });
    return { countFrom };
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
          // Placed in another team by hand, the player is no longer counted
          // for whoever had it.
          ...(auto ? {} : { ownerId: null, ownerTeam: null, ownerSince: null }),
          ...(dto.category === 'CONVERSION' || dto.category === 'RETENTION'
            ? { leftAcquisition: true }
            : {}),
        },
      });
      if (dto.category === 'CONVERSION' || dto.category === 'RETENTION') {
        // The day it moved on, kept from the first time only.
        await tx.lead.updateMany({
          where: {
            organizationId,
            id: { in: dto.leadIds },
            leftAcquisitionAt: null,
          },
          data: { leftAcquisitionAt: new Date() },
        });
      }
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
    await this.prepare(now);
    await this.writeCredits();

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
          owner_id = CASE WHEN c.next IN ('CONVERSION', 'RETENTION') THEN NULL ELSE l.owner_id END,
          owner_team = CASE WHEN c.next IN ('CONVERSION', 'RETENTION') THEN NULL ELSE l.owner_team END,
          owner_since = CASE WHEN c.next IN ('CONVERSION', 'RETENTION') THEN NULL ELSE l.owner_since END,
          left_acquisition = l.left_acquisition OR c.next IN ('CONVERSION', 'RETENTION'),
          left_acquisition_at = CASE
            WHEN l.left_acquisition_at IS NULL AND c.next IN ('CONVERSION', 'RETENTION')
              THEN ${now}::timestamp
            ELSE l.left_acquisition_at END,
          updated_at = now()
      FROM (
        SELECT l2.id,
               (CASE
                  WHEN l2.last_deposit_at IS NOT NULL
                       AND l2.last_deposit_at < ${now}::timestamp - make_interval(days =>
                         COALESCE((o.settings -> 'leadTeams' ->> 'quietDays')::int, ${DEFAULT_QUIET_DAYS}::int))
                    THEN 'RETENTION'
                  WHEN l2.last_deposit_at IS NOT NULL THEN 'ACTIVE'
                  WHEN l2.registered_at IS NULL THEN 'ACQUISITION'
                  -- Whoever brought the player in keeps the number for the
                  -- admin's days, so a first deposit still counts for them.
                  WHEN l2.credited_to_id IS NOT NULL
                       AND l2.already_registered = false
                       AND l2.left_acquisition = false
                       AND l2.registered_at >= ${now}::timestamp - make_interval(days =>
                         COALESCE((o.settings -> 'leadTeams' ->> 'firstDepositDays')::int, ${DEFAULT_FIRST_DEPOSIT_DAYS}::int))
                    THEN 'ACQUISITION'
                  ELSE 'CONVERSION'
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

  /**
   * Before deposits are read: who works in which team, and whose each player
   * is. Run at the start of a check so a deposit just after a call counts.
   */
  async prepare(now = new Date()): Promise<void> {
    await this.refreshTeams(now);
    await this.claimOwners();
  }

  /**
   * Counts these deposits for whoever the player belongs to. The platform's
   * transaction id is the key, so a deposit read twice, or seen both through
   * a sign-up link and through a called number, counts once.
   */
  async creditDeposits(deposits: PlatformDeposit[]): Promise<number> {
    const priced = deposits.filter((deposit) => deposit.id && deposit.amount);
    if (!priced.length) return 0;
    const leads =
      (await this.prisma.lead.findMany({
        where: {
          phone: { in: [...new Set(priced.map((deposit) => deposit.phone))] },
          deletedAt: null,
          ownerId: { not: null },
        },
        select: {
          id: true,
          organizationId: true,
          phone: true,
          ownerId: true,
          ownerTeam: true,
          ownerSince: true,
        },
      })) ?? [];
    const data = leads.flatMap((lead) =>
      priced
        .filter(
          (deposit) =>
            deposit.phone === lead.phone &&
            lead.ownerSince !== null &&
            deposit.at >= lead.ownerSince,
        )
        .map((deposit) => ({
          organizationId: lead.organizationId,
          userId: lead.ownerId as string,
          team: lead.ownerTeam as LeadCategory,
          kind: 'DEPOSIT' as const,
          key: deposit.id as string,
          leadId: lead.id,
          amount: deposit.amount as string,
          occurredAt: deposit.at,
        })),
    );
    if (!data.length) return 0;
    const created = await this.prisma.leadCredit.createMany({
      data,
      skipDuplicates: true,
    });
    return created.count;
  }

  /**
   * Keeps the record of each telemarketer's team. Someone whose team changed
   * starts again: the date is noted, and players that counted for them in
   * the old team stop counting for them.
   */
  private async refreshTeams(now: Date): Promise<void> {
    const organizations = await this.prisma.organization.findMany({
      select: { id: true },
    });
    for (const { id: organizationId } of organizations) {
      const members = await this.leads.telemarketers(organizationId);
      if (!members.length) continue;
      const known = new Map(
        (
          await this.prisma.telemarketerTeam.findMany({
            where: { organizationId },
          })
        ).map((row) => [row.userId, row]),
      );
      for (const member of members) {
        const before = known.get(member.id);
        if (!before) {
          // First seen: everything they did so far stays theirs.
          await this.prisma.telemarketerTeam.create({
            data: {
              organizationId,
              userId: member.id,
              team: member.team,
              since: new Date(0),
            },
          });
        } else if (before.team !== member.team) {
          await this.prisma.telemarketerTeam.update({
            where: {
              organizationId_userId: { organizationId, userId: member.id },
            },
            data: { team: member.team, since: now },
          });
          await this.prisma.lead.updateMany({
            where: { organizationId, ownerId: member.id },
            data: { ownerId: null, ownerTeam: null, ownerSince: null },
          });
          this.logger.log(
            `A telemarketer moved from ${before.team} to ${member.team} and starts again`,
          );
        }
      }
    }
  }

  /** Decides whose each player is, where nobody has them yet. */
  private async claimOwners(): Promise<void> {
    // Acquisition: the person the registration counts for, from the day the
    // player registered, for as long as the number has not moved on.
    await this.prisma.$executeRaw`
      UPDATE leads l
      SET owner_id = l.credited_to_id,
          owner_team = 'ACQUISITION',
          owner_since = l.registered_at
      FROM leads x
      LEFT JOIN telemarketer_teams t
        ON t.organization_id = x.organization_id AND t.user_id = x.credited_to_id
      WHERE x.id = l.id
        AND l.deleted_at IS NULL
        AND l.owner_id IS NULL
        AND l.credited_to_id IS NOT NULL
        AND l.already_registered = false
        AND l.registered_at IS NOT NULL
        AND l.left_acquisition = false
        AND l.category IN ('ACQUISITION', 'ACTIVE')
        AND (t.user_id IS NULL
             OR (t.team = 'ACQUISITION' AND l.registered_at >= t.since))`;

    // Conversion and Retention: the person holding the number, from the
    // moment they rang it.
    await this.prisma.$executeRaw`
      UPDATE leads
      SET owner_id = last_called_by_id,
          owner_team = category,
          owner_since = last_called_at
      WHERE deleted_at IS NULL
        AND owner_id IS NULL
        AND category IN ('CONVERSION', 'RETENTION')
        AND assigned_to_id IS NOT NULL
        AND last_called_by_id = assigned_to_id
        AND last_called_at >= assigned_at`;
  }

  /** Writes what counts for whom. Safe to repeat: nothing is counted twice. */
  private async writeCredits(): Promise<void> {
    // A registration counts once, for the Acquisition person who brought it.
    await this.prisma.$executeRaw`
      INSERT INTO lead_credits
        (id, organization_id, user_id, team, kind, key, lead_id, occurred_at)
      SELECT gen_random_uuid(), l.organization_id, l.credited_to_id,
             'ACQUISITION', 'REGISTRATION', l.id::text, l.id, l.registered_at
      FROM leads l
      LEFT JOIN telemarketer_teams t
        ON t.organization_id = l.organization_id AND t.user_id = l.credited_to_id
      WHERE l.deleted_at IS NULL
        AND l.credited_to_id IS NOT NULL
        AND l.already_registered = false
        AND l.registered_at IS NOT NULL
        AND (t.user_id IS NULL
             OR (t.team = 'ACQUISITION' AND l.registered_at >= t.since))
      ON CONFLICT (organization_id, kind, key) DO NOTHING`;

    // Deposits kept with a number, for whoever the player belongs to.
    await this.prisma.$executeRaw`
      INSERT INTO lead_credits
        (id, organization_id, user_id, team, kind, key, lead_id, amount, occurred_at)
      SELECT gen_random_uuid(), l.organization_id, l.owner_id, l.owner_team,
             'DEPOSIT', d.platform_transaction_id, l.id, d.amount, d.occurred_at
      FROM lead_deposits d
      JOIN leads l ON l.id = d.lead_id
      WHERE l.deleted_at IS NULL
        AND l.owner_id IS NOT NULL
        AND d.occurred_at >= l.owner_since
      ON CONFLICT (organization_id, kind, key) DO NOTHING`;
  }
}

export type { Team };
