import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '@/modules/audit/audit.service';
import { PlatformService } from '@/modules/platform/platform.service';
import { PrismaService } from '@/prisma/prisma.service';
import { AuthUser } from '@/types/auth-user.interface';
import { Period, periodOf, teamsOf } from './lead-teams';
import { LeadsService } from './leads.service';
import {
  PlatformMovement,
  readCodeOwner,
  readReferrals,
} from './platform-records';

const CODE = /^[A-Za-z0-9]{4,32}$/;
/** How often the platform is asked again who signed up with a code. */
const SIGNUPS_EVERY_MS = 10 * 60 * 1000;
const SIGNUPS_PER_PAGE = 100;
/** Days after registering through a link in which a deposit shows on the number. */
const TRACKING_WINDOW_DAYS = 30;
const MAX_SIGNUP_PAGES = 50;
const MAX_LINKS_PER_PERSON = 10;
/** Adding and removing telemarketers' links. */
const MANAGE_PERMISSION = 'referral:manage';

export interface ReferralStats {
  signups: number;
  /** Referred players who have paid in at least once. */
  depositors: number;
  deposits: string;
  depositCount: number;
  withdrawals: string;
  withdrawalCount: number;
}

const NOTHING: ReferralStats = {
  signups: 0,
  depositors: 0,
  deposits: '0.00',
  depositCount: 0,
  withdrawals: '0.00',
  withdrawalCount: 0,
};

/** Adds up the results of several links. */
function sum(rows: ReferralStats[]): ReferralStats {
  const money = (pick: (row: ReferralStats) => string) =>
    rows
      .reduce((total, row) => total.plus(pick(row)), new Prisma.Decimal(0))
      .toFixed(2);
  const count = (pick: (row: ReferralStats) => number) =>
    rows.reduce((total, row) => total + pick(row), 0);
  return {
    signups: count((row) => row.signups),
    depositors: count((row) => row.depositors),
    deposits: money((row) => row.deposits),
    depositCount: count((row) => row.depositCount),
    withdrawals: money((row) => row.withdrawals),
    withdrawalCount: count((row) => row.withdrawalCount),
  };
}

/** Where the sign-up link points; the code is added to the end. */
export function referralUrl(code: string): string {
  const base =
    process.env.REFERRAL_LINK_BASE ??
    'https://www.chezascore.com/register?ref=';
  return `${base}${code}`;
}

/** Takes a whole link (…/register?ref=CODE) or just the code. */
export function parseReferralCode(input: string): string | null {
  const text = input.trim();
  let code = text;
  if (/[/?=]/.test(text)) {
    try {
      const url = new URL(
        /^https?:\/\//i.test(text) ? text : `https://${text}`,
      );
      code = url.searchParams.get('ref') ?? '';
    } catch {
      return null;
    }
  }
  return CODE.test(code) ? code : null;
}

/**
 * Each telemarketer's own ChezaScore sign-up links (one or several). The platform is asked who
 * registered with the code; their deposits and withdrawals are picked out of
 * the transactions lead tracking already reads.
 */
@Injectable()
export class ReferralsService {
  private readonly logger = new Logger(ReferralsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly platform: PlatformService,
    private readonly audit: AuditService,
    private readonly leads: LeadsService,
  ) {}

  /** The caller's own links, what each has brought in, and the sum. */
  async mine(user: AuthUser, period: Period = periodOf()) {
    const links = await this.prisma.referralLink.findMany({
      where: { organizationId: user.organizationId, userId: user.userId },
      orderBy: { createdAt: 'asc' },
    });
    const stats = await this.stats(
      links.map((link) => link.id),
      period,
    );
    const rows = links.map((link) => ({
      id: link.id,
      ...this.present(link),
      stats: stats.get(link.id) ?? NOTHING,
    }));
    return {
      links: rows,
      stats: sum(rows.map((row) => row.stats)),
      /** Sign-up links are for Acquisition; the other teams work numbers only. */
      allowed: await this.inAcquisition(user),
      /** False for a telemarketer: their links are added for them. */
      canEdit: this.manages(user),
    };
  }

  private async inAcquisition(user: AuthUser): Promise<boolean> {
    const teams = await teamsOf(this.prisma, user.organizationId, [
      user.userId,
    ]);
    return (teams.get(user.userId) ?? 'ACQUISITION') === 'ACQUISITION';
  }

  /** Whether the caller hands out links: the Lead Telemarketer and admins. */
  private manages(user: AuthUser): boolean {
    return (
      user.roles.includes('SUPER_ADMIN') ||
      user.permissions.includes(MANAGE_PERMISSION)
    );
  }

  private assertManages(user: AuthUser): void {
    if (this.manages(user)) return;
    throw new ForbiddenException({
      code: 'REFERRAL_MANAGED_FOR_YOU',
      message:
        'Your sign-up link is added by your Lead Telemarketer or an admin. Ask them to add or change it.',
    });
  }

  /**
   * Every Acquisition telemarketer with the links they hold, for the people
   * who hand links out. Someone with no link yet is listed too.
   */
  async managed(user: AuthUser) {
    this.assertManages(user);
    const organizationId = user.organizationId;
    const people = (await this.leads.telemarketers(organizationId)).filter(
      (member) => member.team === 'ACQUISITION',
    );
    const links = await this.prisma.referralLink.findMany({
      where: {
        organizationId,
        userId: { in: people.map((member) => member.id) },
      },
      orderBy: { createdAt: 'asc' },
    });
    return people.map((member) => ({
      id: member.id,
      firstName: member.firstName,
      lastName: member.lastName,
      status: member.status,
      links: links
        .filter((link) => link.userId === member.id)
        .map((link) => ({ id: link.id, ...this.present(link) })),
    }));
  }

  /**
   * Gives a telemarketer one more link, after checking the code exists on
   * ChezaScore. Only the Lead Telemarketer and admins do this; the links the
   * person already holds stay as they are.
   */
  async addFor(targetUserId: string, input: string, user: AuthUser) {
    this.assertManages(user);
    const organizationId = user.organizationId;
    const target = (await this.leads.telemarketers(organizationId)).find(
      (member) => member.id === targetUserId,
    );
    if (!target) {
      throw new NotFoundException({
        code: 'REFERRAL_PERSON_NOT_FOUND',
        message: 'That person is not a telemarketer here',
      });
    }
    if (target.team !== 'ACQUISITION') {
      throw new BadRequestException({
        code: 'REFERRAL_ACQUISITION_ONLY',
        message:
          'Sign-up links are for the Acquisition team. The other teams work numbers only.',
      });
    }
    const typed = parseReferralCode(input);
    if (!typed) {
      throw new BadRequestException({
        code: 'REFERRAL_LINK_INVALID',
        message:
          'Paste the whole ChezaScore link, or just the code at the end of it',
      });
    }
    const code = readCodeOwner(
      await this.platform.findReferralCodeOwner(typed),
      typed,
    );
    if (!code) {
      throw new BadRequestException({
        code: 'REFERRAL_CODE_NOT_FOUND',
        message: 'ChezaScore does not know that referral code',
      });
    }

    const taken = await this.prisma.referralLink.findUnique({
      where: { organizationId_code: { organizationId, code } },
      select: { userId: true },
    });
    if (taken) {
      throw new ConflictException(
        taken.userId === targetUserId
          ? {
              code: 'REFERRAL_LINK_EXISTS',
              message: 'This person already has that link',
            }
          : {
              code: 'REFERRAL_CODE_TAKEN',
              message: 'Someone else here already uses that referral code',
            },
      );
    }
    const owned = await this.prisma.referralLink.count({
      where: { organizationId, userId: targetUserId },
    });
    if (owned >= MAX_LINKS_PER_PERSON) {
      throw new BadRequestException({
        code: 'REFERRAL_LINK_LIMIT',
        message: `A person can have at most ${MAX_LINKS_PER_PERSON} links. Remove one first.`,
      });
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.referralLink.create({
        data: { organizationId, userId: targetUserId, code },
      });
      await this.audit.log(
        {
          organizationId,
          actorId: user.userId,
          action: 'referral.link_set',
          category: 'referral',
          targetType: 'referral_code',
          targetId: code,
          correlationId: user.requestId,
          metadata: { forUserId: targetUserId },
        },
        tx,
      );
    });
    // Show today's sign-ups straight away instead of after the next check.
    await this.syncSignups();
    return this.managed(user);
  }

  /**
   * Takes a link away from a telemarketer, with its sign-up and money
   * counts. Players already counted for the person stay counted.
   */
  async removeFor(linkId: string, user: AuthUser) {
    this.assertManages(user);
    const organizationId = user.organizationId;
    const link = await this.prisma.referralLink.findFirst({
      where: { id: linkId, organizationId },
      select: { id: true, code: true, userId: true },
    });
    if (!link) {
      throw new NotFoundException({
        code: 'REFERRAL_LINK_NOT_FOUND',
        message: 'That link no longer exists',
      });
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.referralLink.delete({ where: { id: link.id } });
      await this.audit.log(
        {
          organizationId,
          actorId: user.userId,
          action: 'referral.link_removed',
          category: 'referral',
          targetType: 'referral_code',
          targetId: link.code,
          correlationId: user.requestId,
          metadata: { forUserId: link.userId },
        },
        tx,
      );
    });
    return this.managed(user);
  }

  /**
   * The older way: a person saving their own link. Links are now handed out
   * by the Lead Telemarketer and admins, who may still add one to themselves.
   */
  async addMine(input: string, user: AuthUser) {
    await this.addFor(user.userId, input, user);
    return this.mine(user);
  }

  async removeMine(linkId: string, user: AuthUser) {
    this.assertManages(user);
    const own = await this.prisma.referralLink.findFirst({
      where: {
        id: linkId,
        organizationId: user.organizationId,
        userId: user.userId,
      },
      select: { id: true },
    });
    if (!own) {
      throw new NotFoundException({
        code: 'REFERRAL_LINK_NOT_FOUND',
        message: 'That link is not one of yours',
      });
    }
    await this.removeFor(linkId, user);
    return this.mine(user);
  }

  /** One row per person with all their links added up, and the company totals. */
  async all(user: AuthUser, period: Period = periodOf()) {
    const links = await this.prisma.referralLink.findMany({
      where: { organizationId: user.organizationId },
      include: {
        user: { select: { id: true, firstName: true, lastName: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    const stats = await this.stats(
      links.map((link) => link.id),
      period,
    );
    const byPerson = new Map<
      string,
      {
        user: (typeof links)[number]['user'];
        codes: string[];
        stats: ReferralStats[];
      }
    >();
    for (const link of links) {
      const row = byPerson.get(link.userId) ?? {
        user: link.user,
        codes: [],
        stats: [],
      };
      row.codes.push(link.code);
      row.stats.push(stats.get(link.id) ?? NOTHING);
      byPerson.set(link.userId, row);
    }
    const people = [...byPerson.values()].map((row) => ({
      ...row.user,
      codes: row.codes,
      ...sum(row.stats),
    }));
    return { totals: sum(people), people };
  }

  /**
   * Asks the platform who signed up with each code that has not been checked
   * lately. A failure is logged and tried again next time.
   */
  async syncSignups(now = new Date()): Promise<number> {
    if (!this.platform.isConfigured()) return 0;
    const links = await this.prisma.referralLink.findMany({
      where: {
        OR: [
          { signupsSyncedAt: null },
          {
            signupsSyncedAt: {
              lt: new Date(now.getTime() - SIGNUPS_EVERY_MS),
            },
          },
        ],
      },
      select: { id: true, code: true },
    });

    let added = 0;
    for (const link of links) {
      try {
        for (let page = 1; page <= MAX_SIGNUP_PAGES; page++) {
          const reply = await this.platform.listSignupsByReferralCode(
            link.code,
            page,
            SIGNUPS_PER_PAGE,
          );
          const listed = (reply as { users?: unknown[] } | null)?.users;
          const referrals = readReferrals(reply, link.code);
          if (referrals.length) {
            const created = await this.prisma.referralSignup.createMany({
              data: referrals.map((referral) => ({
                linkId: link.id,
                platformUserId: referral.userId,
                phone: referral.phone,
                registeredAt: referral.registeredAt,
              })),
              skipDuplicates: true,
            });
            added += created.count;
            // Sign-ups stored before numbers were kept get theirs now.
            for (const referral of referrals) {
              if (!referral.phone) continue;
              await this.prisma.referralSignup.updateMany({
                where: {
                  linkId: link.id,
                  platformUserId: referral.userId,
                  phone: null,
                },
                data: { phone: referral.phone },
              });
            }
          }
          if (!Array.isArray(listed) || listed.length < SIGNUPS_PER_PAGE) break;
        }
        await this.prisma.referralLink.update({
          where: { id: link.id },
          data: { signupsSyncedAt: now },
        });
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'unknown error';
        this.logger.warn(`Referral sign-ups could not be read: ${reason}`);
      }
    }
    return added;
  }

  /**
   * The link comes first: a number on the leads list whose owner registered
   * through someone's link is marked registered and counted for that person,
   * whether or not it was called. A registration already counted for another
   * telemarketer is left alone. Returns how many numbers were updated and the
   * earliest of their sign-ups, so deposits can be read back that far.
   */
  async creditLeads(): Promise<{ credited: number; since: Date | null }> {
    // A player who came through a link but whose number nobody uploaded gets
    // a number of their own, so they are counted and followed like the rest:
    // one player, one number, whichever way they were found.
    const added = await this.prisma.$queryRaw<{ registered_at: Date }[]>`
      INSERT INTO leads
        (id, organization_id, phone, created_by, registered_at,
         already_registered, credited_to_id, via_referral, tracking_until,
         platform_checked_at, updated_at)
      SELECT gen_random_uuid(), k.organization_id, s.phone, k.user_id,
             s.registered_at, false, k.user_id, true,
             s.registered_at + (${TRACKING_WINDOW_DAYS} * interval '1 day'),
             now(), now()
      FROM referral_signups s
      JOIN referral_links k ON k.id = s.link_id
      LEFT JOIN telemarketer_teams t
        ON t.organization_id = k.organization_id AND t.user_id = k.user_id
      WHERE s.phone IS NOT NULL
        AND (t.user_id IS NULL
             OR (t.team = 'ACQUISITION' AND s.registered_at >= t.since))
      ON CONFLICT (organization_id, phone) DO NOTHING
      RETURNING registered_at`;

    // Only a link of someone working Acquisition counts, and only sign-ups
    // since they joined that team.
    const rows = await this.prisma.$queryRaw<{ registered_at: Date }[]>`
      UPDATE leads l
      SET registered_at = s.registered_at,
          already_registered = false,
          credited_to_id = k.user_id,
          via_referral = true,
          tracking_until = COALESCE(
            l.tracking_until,
            s.registered_at + (${TRACKING_WINDOW_DAYS} * interval '1 day')
          ),
          platform_checked_at = now(),
          updated_at = now()
      FROM referral_signups s
      JOIN referral_links k ON k.id = s.link_id
      LEFT JOIN telemarketer_teams t
        ON t.organization_id = k.organization_id AND t.user_id = k.user_id
      WHERE l.organization_id = k.organization_id
        AND (t.user_id IS NULL
             OR (t.team = 'ACQUISITION' AND s.registered_at >= t.since))
        AND l.phone = s.phone
        AND l.deleted_at IS NULL
        AND l.via_referral = false
        AND (l.credited_to_id IS NULL OR l.credited_to_id = k.user_id)
      RETURNING l.registered_at`;
    const times = [...(added ?? []), ...rows].map((row) =>
      new Date(row.registered_at).getTime(),
    );
    return {
      credited: (added?.length ?? 0) + rows.length,
      since: times.length > 0 ? new Date(Math.min(...times)) : null,
    };
  }

  /**
   * Links whose players' older deposits and withdrawals have not been read
   * yet, and the earliest sign-up among them: how far back to read.
   */
  async pendingHistory(): Promise<{ linkIds: string[]; since: Date | null }> {
    const links = await this.prisma.referralLink.findMany({
      // Not before the sign-ups themselves are known.
      where: { historyReadAt: null, signupsSyncedAt: { not: null } },
      select: { id: true },
    });
    const linkIds = links.map((link) => link.id);
    if (!linkIds.length) return { linkIds, since: null };
    const earliest = await this.prisma.referralSignup.aggregate({
      where: { linkId: { in: linkIds } },
      _min: { registeredAt: true },
    });
    return { linkIds, since: earliest._min.registeredAt };
  }

  async markHistoryRead(linkIds: string[]): Promise<void> {
    if (!linkIds.length) return;
    await this.prisma.referralLink.updateMany({
      where: { id: { in: linkIds } },
      data: { historyReadAt: new Date() },
    });
  }

  /** Keeps the deposits and withdrawals that belong to referred players. */
  async recordTransactions(movements: PlatformMovement[]): Promise<number> {
    if (!movements.length) return 0;
    const signups = await this.prisma.referralSignup.findMany({
      where: {
        platformUserId: {
          in: [...new Set(movements.map((movement) => movement.userId))],
        },
      },
      select: { id: true, platformUserId: true },
    });
    if (!signups.length) return 0;

    const data = signups.flatMap((signup) =>
      movements
        .filter((movement) => movement.userId === signup.platformUserId)
        .map((movement) => ({
          signupId: signup.id,
          platformTransactionId: movement.id,
          type: movement.type,
          amount: movement.amount,
          occurredAt: movement.at,
        })),
    );
    const created = await this.prisma.referralTransaction.createMany({
      data,
      skipDuplicates: true,
    });
    return created.count;
  }

  private present(link: {
    code: string;
    createdAt: Date;
    signupsSyncedAt: Date | null;
    historyReadAt: Date | null;
  }) {
    return {
      /** False while older deposits and withdrawals are still being read. */
      historyRead: link.historyReadAt !== null,
      code: link.code,
      url: referralUrl(link.code),
      addedAt: link.createdAt,
      checkedAt: link.signupsSyncedAt,
    };
  }

  /**
   * What each link brought in during the period: players who signed up in
   * it, and the money moved in it by any of the link's players.
   */
  private async stats(
    linkIds: string[],
    period: Period,
  ): Promise<Map<string, ReferralStats>> {
    const result = new Map<string, ReferralStats>();
    if (!linkIds.length) return result;
    const rows = await this.prisma.$queryRaw<
      Array<{
        linkId: string;
        signups: number;
        depositors: number;
        deposits: string;
        depositCount: number;
        withdrawals: string;
        withdrawalCount: number;
      }>
    >`
      SELECT s.link_id AS "linkId",
             count(DISTINCT s.id) FILTER (
               WHERE s.registered_at >= ${period.start}::timestamp
                 AND s.registered_at < ${period.end}::timestamp
             )::int AS signups,
             count(DISTINCT s.id) FILTER (WHERE t.type = 'DEPOSIT')::int AS depositors,
             coalesce(sum(t.amount) FILTER (WHERE t.type = 'DEPOSIT'), 0)::text AS deposits,
             count(t.id) FILTER (WHERE t.type = 'DEPOSIT')::int AS "depositCount",
             coalesce(sum(t.amount) FILTER (WHERE t.type = 'WITHDRAWAL'), 0)::text AS withdrawals,
             count(t.id) FILTER (WHERE t.type = 'WITHDRAWAL')::int AS "withdrawalCount"
      FROM referral_signups s
      LEFT JOIN referral_transactions t ON t.signup_id = s.id
        AND t.occurred_at >= ${period.start}::timestamp
        AND t.occurred_at < ${period.end}::timestamp
      WHERE s.link_id IN (${Prisma.join(linkIds.map((id) => Prisma.sql`${id}::uuid`))})
      GROUP BY s.link_id`;
    for (const { linkId, deposits, withdrawals, ...counts } of rows) {
      result.set(linkId, {
        ...counts,
        deposits: new Prisma.Decimal(deposits).toFixed(2),
        withdrawals: new Prisma.Decimal(withdrawals).toFixed(2),
      });
    }
    return result;
  }
}
