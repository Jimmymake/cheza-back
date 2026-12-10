import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CallOutcome, LeadCategory, Prisma } from '@prisma/client';
import { AuditService } from '@/modules/audit/audit.service';
import { PrismaService } from '@/prisma/prisma.service';
import { AuthUser } from '@/types/auth-user.interface';
import {
  Period,
  TEAMS,
  Team,
  countFromOf,
  periodOf,
  teamsOf,
} from './lead-teams';
import {
  AssignLeadsDto,
  DeleteLeadsDto,
  ImportLeadsDto,
  LeadDaysQueryDto,
  maxImportRows,
  LeadQueryDto,
  LogCallDto,
} from './dto/lead.dto';
import { normalizePhone } from './phone.util';

/** Days after a call in which a registration or deposit counts for the caller. */
export const TRACKING_WINDOW_DAYS = 30;
const TELEMARKETER_ROLE = 'TELEMARKETER';
const LEAD_ROLE = 'TELEMARKETER_LEAD';
/** East Africa Time is always three hours ahead of UTC. */
const EAT_OFFSET_MS = 3 * 60 * 60 * 1000;

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Callbacks that are due come first, then numbers nobody has rung.
const LIST_ORDER: Prisma.LeadOrderByWithRelationInput[] = [
  { callbackAt: { sort: 'asc', nulls: 'last' } },
  { callCount: 'asc' },
  { createdAt: 'asc' },
  { id: 'asc' },
];

/**
 * How the unassigned pool is handed out: numbers ChezaScore has already been
 * asked about go first (so a player is not handed out by mistake), oldest first.
 */
export const POOL_ORDER: Prisma.LeadOrderByWithRelationInput[] = [
  { platformCheckedAt: { sort: 'asc', nulls: 'last' } },
  { createdAt: 'asc' },
  { id: 'asc' },
];

const person = {
  select: { id: true, firstName: true, lastName: true },
} as const;

/** The Lead Telemarketer and Super Admin see every number; a telemarketer only their own. */
function seesAll(user: AuthUser): boolean {
  return (
    user.roles.includes('SUPER_ADMIN') ||
    user.permissions.includes('lead:read:all')
  );
}

@Injectable()
export class LeadsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Numbers the caller may see: everything, or just what is assigned to them. */
  private scope(user: AuthUser): Prisma.LeadWhereInput {
    return {
      organizationId: user.organizationId,
      deletedAt: null,
      ...(seesAll(user) ? {} : { assignedToId: user.userId }),
    };
  }

  /** The caller's scope narrowed by the list filters. */
  private filter(query: LeadQueryDto, user: AuthUser): Prisma.LeadWhereInput {
    const where: Prisma.LeadWhereInput = { ...this.scope(user) };

    if (seesAll(user) && query.assignedTo) {
      if (query.assignedTo === 'unassigned') where.assignedToId = null;
      else if (UUID.test(query.assignedTo))
        where.assignedToId = query.assignedTo;
      else
        throw new BadRequestException(
          'assignedTo must be a user id or "unassigned"',
        );
    }
    if (query.category) where.category = query.category;
    if (query.assignedOn) {
      // The whole day in East Africa Time, which is always three hours ahead.
      const start = new Date(`${query.assignedOn}T00:00:00+03:00`);
      if (Number.isNaN(start.getTime())) {
        throw new BadRequestException('assignedOn is not a real date');
      }
      where.assignedAt = {
        gte: start,
        lt: new Date(start.getTime() + 24 * 60 * 60 * 1000),
      };
      // A day's numbers are numbers somebody holds.
      where.assignedToId ??= { not: null };
    }
    if (query.stage === 'not_called') where.callCount = 0;
    if (query.stage === 'called') where.callCount = { gt: 0 };
    if (query.stage === 'callback') where.callbackAt = { not: null };
    if (query.stage === 'registered') where.registeredAt = { not: null };
    if (query.stage === 'deposited') where.depositedAt = { not: null };

    const digits = query.search?.replace(/\D/g, '');
    if (digits) {
      // People search the way they dial: 0712... is stored as 254712...
      where.phone = { contains: digits.replace(/^0/, '') };
    }
    return where;
  }

  async findAll(query: LeadQueryDto, user: AuthUser) {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 50));
    const where = this.filter(query, user);

    const [items, total] = await Promise.all([
      this.prisma.lead.findMany({
        where,
        include: { assignedTo: person },
        orderBy: LIST_ORDER,
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.lead.count({ where }),
    ]);

    const amounts = await this.depositAmounts(items.map((item) => item.id));
    return {
      data: items.map((item) => ({
        ...item,
        depositAmount: amounts.get(item.id) ?? null,
      })),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  async findOne(id: string, user: AuthUser) {
    const lead = await this.prisma.lead.findFirst({
      where: { ...this.scope(user), id },
      include: {
        assignedTo: person,
        creditedTo: person,
        calls: { orderBy: { calledAt: 'desc' }, include: { user: person } },
        assignments: {
          orderBy: { createdAt: 'desc' },
          include: { fromUser: person, toUser: person, assignedBy: person },
        },
      },
    });
    if (!lead) throw new NotFoundException('Number not found');
    // Who held the number before is the lead's business. A telemarketer gets
    // the call reports, which they need to pick the conversation up, and
    // nothing about how the number moved around the team.
    const depositAmount =
      (await this.depositAmounts([lead.id])).get(lead.id) ?? null;
    return seesAll(user)
      ? { ...lead, depositAmount }
      : { ...lead, depositAmount, assignments: [] };
  }

  /**
   * The ids of the first `take` numbers in a list, in the order the list shows
   * them, so the lead can tick 50 or 140 in a row without paging through.
   */
  /**
   * For the calendar above the list: each day of a month on which numbers
   * were given out, with how many and how many are still not called. A
   * telemarketer gets their own; the lead gets everyone's, or one person's.
   */
  async days(query: LeadDaysQueryDto, user: AuthUser, now = new Date()) {
    const today = new Date(now.getTime() + EAT_OFFSET_MS)
      .toISOString()
      .slice(0, 10);
    const month = query.month ?? today.slice(0, 7);
    const start = new Date(`${month}-01T00:00:00+03:00`);
    const end = new Date(start);
    end.setUTCMonth(end.getUTCMonth() + 1);

    const holder = seesAll(user) ? query.assignedTo : user.userId;
    const rows = await this.prisma.$queryRaw<
      Array<{ day: string; total: number; notCalled: number }>
    >`
      SELECT to_char(assigned_at + interval '3 hours', 'YYYY-MM-DD') AS day,
             count(*)::int AS total,
             count(*) FILTER (WHERE call_count = 0)::int AS "notCalled"
      FROM leads
      WHERE organization_id = ${user.organizationId}::uuid
        AND deleted_at IS NULL
        AND assigned_to_id IS NOT NULL
        AND assigned_at >= ${start}
        AND assigned_at < ${end}
        ${holder ? Prisma.sql`AND assigned_to_id = ${holder}::uuid` : Prisma.empty}
      GROUP BY 1
      ORDER BY 1`;
    return { month, today, days: rows };
  }

  async firstIds(query: LeadQueryDto, take: number, user: AuthUser) {
    const leads = await this.prisma.lead.findMany({
      where: this.filter(query, user),
      select: { id: true },
      orderBy: LIST_ORDER,
      take,
    });
    return { ids: leads.map((lead) => lead.id) };
  }

  /**
   * The counts shown above the list, for the numbers the caller may see. The
   * lead can narrow it to one telemarketer to see how that person is doing.
   */
  async summary(
    user: AuthUser,
    assignedTo?: string,
    period: Period = periodOf(),
  ) {
    const within = { gte: period.start, lt: period.end };
    const base = this.filter({ assignedTo }, user);
    const now = new Date();
    const [
      total,
      unassigned,
      notCalled,
      called,
      callbacksDue,
      registered,
      deposited,
    ] = await Promise.all([
      this.prisma.lead.count({ where: base }),
      seesAll(user)
        ? // Numbers that can still be handed out: a player is never assigned.
          this.prisma.lead.count({
            where: {
              ...base,
              assignedToId: null,
              category: { in: [...TEAMS] },
            },
          })
        : Promise.resolve(0),
      this.prisma.lead.count({ where: { ...base, callCount: 0 } }),
      this.prisma.lead.count({ where: { ...base, callCount: { gt: 0 } } }),
      this.prisma.lead.count({ where: { ...base, callbackAt: { lte: now } } }),
      this.prisma.lead.count({
        where: { ...base, registeredAt: within },
      }),
      // Players who paid in during the period, each counted once.
      this.prisma.lead.count({
        where: { ...base, deposits: { some: { occurredAt: within } } },
      }),
    ]);
    // How the last call to each number went.
    const byOutcome = await this.prisma.lead.groupBy({
      by: ['lastOutcome'],
      where: { ...base, lastOutcome: { not: null } },
      _count: { _all: true },
    });
    const outcomes = Object.fromEntries(
      Object.values(CallOutcome).map((outcome) => [
        outcome,
        byOutcome.find((row) => row.lastOutcome === outcome)?._count._all ?? 0,
      ]),
    ) as Record<CallOutcome, number>;
    const paidIn = await this.prisma.leadDeposit.aggregate({
      where: { lead: base, occurredAt: within },
      _sum: { amount: true },
    });
    const byCategory = await this.prisma.lead.groupBy({
      by: ['category'],
      where: base,
      _count: { _all: true },
    });
    const categories = Object.fromEntries(
      Object.values(LeadCategory).map((category) => [
        category,
        byCategory.find((row) => row.category === category)?._count._all ?? 0,
      ]),
    ) as Record<LeadCategory, number>;
    return {
      outcomes,
      /** How many of these numbers stand in each category. */
      categories,
      /** The caller's own team, for someone who works numbers. */
      team: seesAll(user)
        ? null
        : ((await teamsOf(this.prisma, user.organizationId, [user.userId])).get(
            user.userId,
          ) ?? null),
      /** Money paid in by called players while their number was watched. */
      depositAmount: (paidIn._sum.amount ?? new Prisma.Decimal(0)).toFixed(2),
      scope: seesAll(user) ? 'all' : 'mine',
      total,
      unassigned,
      notCalled,
      called,
      callbacksDue,
      registered,
      deposited,
      trackingWindowDays: TRACKING_WINDOW_DAYS,
    };
  }

  /** Every telemarketer in the organization with how their numbers are doing. */
  async team(user: AuthUser) {
    const organizationId = user.organizationId;
    const members = await this.telemarketers(organizationId);
    const ids = members.map((member) => member.id);
    const base = { organizationId, deletedAt: null };
    // After the Super Admin reset the figures, calls, registrations and
    // deposits from before that moment are left out. What each person holds
    // now (assigned, not called) is not a figure and stays.
    const organization = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { settings: true },
    });
    const since = countFromOf(organization?.settings ?? null) ?? new Date(0);

    const [assigned, notCalled, calls, registered, deposited] =
      await Promise.all([
        this.prisma.lead.groupBy({
          by: ['assignedToId'],
          where: { ...base, assignedToId: { in: ids } },
          _count: { _all: true },
        }),
        this.prisma.lead.groupBy({
          by: ['assignedToId'],
          where: { ...base, assignedToId: { in: ids }, callCount: 0 },
          _count: { _all: true },
        }),
        this.prisma.leadCall.groupBy({
          by: ['userId'],
          where: {
            organizationId,
            userId: { in: ids },
            calledAt: { gte: since },
          },
          _count: { _all: true },
        }),
        this.prisma.lead.groupBy({
          by: ['creditedToId'],
          where: {
            ...base,
            creditedToId: { in: ids },
            registeredAt: { gte: since },
          },
          _count: { _all: true },
        }),
        this.prisma.lead.groupBy({
          by: ['creditedToId'],
          where: {
            ...base,
            creditedToId: { in: ids },
            depositedAt: { gte: since },
          },
          _count: { _all: true },
        }),
      ]);

    const tally = <T extends { _count: { _all: number } }>(
      rows: T[],
      key: (row: T) => string | null,
    ) => new Map(rows.map((row) => [key(row), row._count._all]));
    const assignedBy = tally(assigned, (row) => row.assignedToId);
    const notCalledBy = tally(notCalled, (row) => row.assignedToId);
    const callsBy = tally(calls, (row) => row.userId);
    const registeredBy = tally(registered, (row) => row.creditedToId);
    const depositedBy = tally(deposited, (row) => row.creditedToId);
    const amounts = ids.length
      ? await this.prisma.$queryRaw<Array<{ userId: string; amount: string }>>`
          SELECT l.credited_to_id AS "userId", sum(d.amount)::text AS amount
          FROM lead_deposits d JOIN leads l ON l.id = d.lead_id
          WHERE l.organization_id = ${organizationId}::uuid
            AND l.deleted_at IS NULL AND l.credited_to_id IS NOT NULL
            AND d.occurred_at >= ${since}::timestamp
          GROUP BY 1`
      : [];
    const amountBy = new Map(amounts.map((row) => [row.userId, row.amount]));

    return members.map((member) => ({
      ...member,
      assigned: assignedBy.get(member.id) ?? 0,
      notCalled: notCalledBy.get(member.id) ?? 0,
      calls: callsBy.get(member.id) ?? 0,
      registered: registeredBy.get(member.id) ?? 0,
      deposited: depositedBy.get(member.id) ?? 0,
      depositAmount: new Prisma.Decimal(amountBy.get(member.id) ?? 0).toFixed(
        2,
      ),
    }));
  }

  /**
   * Adds the numbers from an uploaded sheet. Numbers the organization already
   * has are skipped, and so are rows that are not phone numbers; the answer
   * says how many of each there were.
   */
  async import(dto: ImportLeadsDto, user: AuthUser) {
    const limit = maxImportRows();
    if (dto.leads.length > limit) {
      throw new BadRequestException({
        code: 'IMPORT_TOO_LARGE',
        message: `Upload at most ${limit.toLocaleString('en')} numbers at a time`,
      });
    }
    const organizationId = user.organizationId;
    if (dto.assignToUserId) {
      await this.assertTelemarketer(organizationId, dto.assignToUserId);
    }

    const rows = new Map<string, string | undefined>();
    let invalid = 0;
    let repeated = 0;
    for (const row of dto.leads) {
      const phone = normalizePhone(row.phone);
      if (!phone) invalid++;
      else if (rows.has(phone)) repeated++;
      else rows.set(phone, row.name?.trim() || undefined);
    }
    const phones = [...rows.keys()];

    const result = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.lead.findMany({
        where: { organizationId, phone: { in: phones } },
        select: { id: true, phone: true, deletedAt: true, registeredAt: true },
      });
      const known = new Set(existing.map((lead) => lead.phone));
      // A number that was removed earlier comes back, history and all.
      const removed = existing.filter((lead) => lead.deletedAt);
      const fresh = phones.filter((phone) => !known.has(phone));
      const now = new Date();
      const assignedToId = dto.assignToUserId ?? null;

      await tx.lead.createMany({
        data: fresh.map((phone) => ({
          organizationId,
          phone,
          name: rows.get(phone),
          assignedToId,
          assignedAt: assignedToId ? now : null,
          createdById: user.userId,
        })),
      });
      if (removed.length) {
        const ids = removed.map((lead) => lead.id);
        await tx.lead.updateMany({
          where: { id: { in: ids } },
          data: { deletedAt: null, assignedToId: null, assignedAt: null },
        });
        // A returning number known to be a player stays in the pool.
        if (assignedToId) {
          await tx.lead.updateMany({
            where: { id: { in: ids }, registeredAt: null },
            data: { assignedToId, assignedAt: now },
          });
        }
      }

      if (assignedToId) {
        const created = await tx.lead.findMany({
          where: {
            organizationId,
            phone: { in: [...fresh, ...removed.map((l) => l.phone)] },
            assignedToId,
          },
          select: { id: true },
        });
        await tx.leadAssignment.createMany({
          data: created.map((lead) => ({
            organizationId,
            leadId: lead.id,
            toUserId: assignedToId,
            assignedById: user.userId,
          })),
        });
      }

      const summary = {
        added: fresh.length + removed.length,
        duplicates: existing.length - removed.length + repeated,
        invalid,
      };
      await this.audit.log(
        {
          organizationId,
          actorId: user.userId,
          action: 'lead.imported',
          category: 'lead',
          targetType: 'lead',
          correlationId: user.requestId,
          metadata: { ...summary, assignedToId },
        },
        tx,
      );
      return summary;
    });

    return result;
  }

  /** Hands numbers to a telemarketer, or back to the pool. Call history stays with the number. */
  async assign(dto: AssignLeadsDto, user: AuthUser) {
    const organizationId = user.organizationId;
    const toUserId = dto.userId;
    if (toUserId) await this.assertTelemarketer(organizationId, toUserId);
    // A person is only given numbers of their own team: Acquisition never
    // gets a player, Conversion only players who have not deposited, and so on.
    const team = toUserId
      ? (await teamsOf(this.prisma, organizationId, [toUserId])).get(toUserId)
      : undefined;

    const moved = await this.prisma.$transaction(async (tx) => {
      const leads = await tx.lead.findMany({
        where: {
          organizationId,
          deletedAt: null,
          ...(dto.takeUnassigned !== undefined
            ? { assignedToId: null }
            : { id: { in: dto.leadIds ?? [] } }),
          // Moving numbers back to the pool is not affected.
          ...(team ? { category: team } : {}),
        },
        select: { id: true, assignedToId: true },
        orderBy: POOL_ORDER,
        ...(dto.takeUnassigned !== undefined
          ? { take: dto.takeUnassigned }
          : {}),
      });
      const changing = leads.filter((lead) => lead.assignedToId !== toUserId);
      if (!changing.length) return 0;

      await tx.lead.updateMany({
        where: { id: { in: changing.map((lead) => lead.id) } },
        data: {
          assignedToId: toUserId,
          assignedAt: toUserId ? new Date() : null,
        },
      });
      await tx.leadAssignment.createMany({
        data: changing.map((lead) => ({
          organizationId,
          leadId: lead.id,
          fromUserId: lead.assignedToId,
          toUserId,
          assignedById: user.userId,
        })),
      });
      await this.audit.log(
        {
          organizationId,
          actorId: user.userId,
          action: toUserId ? 'lead.assigned' : 'lead.unassigned',
          category: 'lead',
          targetType: 'user',
          targetId: toUserId,
          correlationId: user.requestId,
          metadata: { count: changing.length },
        },
        tx,
      );
      return changing.length;
    });

    return { moved };
  }

  /** The telemarketer's report of one call. Starts the 30-day watch on the number. */
  async logCall(id: string, dto: LogCallDto, user: AuthUser) {
    const lead = await this.findOne(id, user);
    // Only the telemarketer holding the number reports on it. The lead hands
    // numbers out and reads the reports; they do not write them.
    if (lead.assignedToId !== user.userId) {
      throw new ForbiddenException('This number is not assigned to you');
    }
    // Whether someone is a ChezaScore player is not the caller's to say: the
    // platform is asked after every report. The outcome stays in the list
    // only for reports written before this rule.
    if (dto.outcome === CallOutcome.ALREADY_REGISTERED) {
      throw new BadRequestException({
        code: 'OUTCOME_NOT_ALLOWED',
        message:
          'You cannot mark a number as registered. ChezaScore is checked for you.',
      });
    }
    const wantsCallback = dto.outcome === CallOutcome.CALL_BACK;
    if (wantsCallback && !dto.callbackAt) {
      throw new BadRequestException('Say when to call back');
    }

    const now = new Date();
    const callbackAt = wantsCallback ? new Date(dto.callbackAt!) : null;
    const trackingUntil = new Date(
      now.getTime() + TRACKING_WINDOW_DAYS * 24 * 60 * 60 * 1000,
    );

    await this.prisma.$transaction(async (tx) => {
      const call = await tx.leadCall.create({
        data: {
          organizationId: user.organizationId,
          leadId: id,
          userId: user.userId,
          outcome: dto.outcome,
          notes: dto.notes?.trim() || null,
          callbackAt,
          calledAt: now,
        },
      });
      await tx.lead.update({
        where: { id },
        data: {
          callCount: { increment: 1 },
          lastOutcome: dto.outcome,
          lastCalledAt: now,
          lastCalledById: user.userId,
          callbackAt,
          // A number already known to be registered has nothing to watch for.
          ...(lead.registeredAt ? {} : { trackingUntil }),
        },
      });
      await this.audit.log(
        {
          organizationId: user.organizationId,
          actorId: user.userId,
          action: 'call.logged',
          category: 'call',
          targetType: 'lead',
          targetId: id,
          correlationId: user.requestId,
          metadata: { callId: call.id, outcome: dto.outcome },
        },
        tx,
      );
    });

    return this.findOne(id, user);
  }

  async remove(id: string, user: AuthUser) {
    await this.findOne(id, user);
    await this.prisma.$transaction(async (tx) => {
      await tx.lead.update({
        where: { id },
        data: { deletedAt: new Date(), assignedToId: null, assignedAt: null },
      });
      await this.audit.log(
        {
          organizationId: user.organizationId,
          actorId: user.userId,
          action: 'lead.deleted',
          category: 'lead',
          targetType: 'lead',
          targetId: id,
          correlationId: user.requestId,
        },
        tx,
      );
    });
    return { message: 'Number removed' };
  }

  /** What each of these numbers' players paid in, as "1500.00"; missing when nothing. */
  private async depositAmounts(leadIds: string[]) {
    const result = new Map<string, string>();
    if (!leadIds.length) return result;
    const rows = await this.prisma.leadDeposit.groupBy({
      by: ['leadId'],
      where: { leadId: { in: leadIds } },
      _sum: { amount: true },
    });
    for (const row of rows ?? []) {
      if (row._sum.amount) result.set(row.leadId, row._sum.amount.toFixed(2));
    }
    return result;
  }

  /**
   * Takes many numbers off the list at once: the ones named, the ones one
   * telemarketer holds, or all of them.
   * Like removing one, a number uploaded again comes back with its history.
   */
  async removeMany(dto: DeleteLeadsDto, user: AuthUser) {
    const organizationId = user.organizationId;
    const holder = dto.assignedToId ?? null;
    const picked = dto.leadIds?.length ? dto.leadIds : null;
    // Exactly one way of choosing, so a slip never removes more than meant.
    const ways = [dto.all === true, holder !== null, picked !== null];
    if (ways.filter(Boolean).length !== 1) {
      throw new BadRequestException({
        code: 'LEAD_DELETE_CHOICE',
        message:
          'Choose the numbers to remove, one telemarketer, or all numbers',
      });
    }
    const all = dto.all === true;
    const removed = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.lead.updateMany({
        where: {
          organizationId,
          deletedAt: null,
          ...(holder
            ? { assignedToId: holder }
            : picked
              ? { id: { in: picked } }
              : {}),
        },
        data: { deletedAt: new Date(), assignedToId: null, assignedAt: null },
      });
      if (count) {
        await this.audit.log(
          {
            organizationId,
            actorId: user.userId,
            action: 'lead.bulk_deleted',
            category: 'lead',
            targetType: 'organization',
            targetId: organizationId,
            correlationId: user.requestId,
            metadata: {
              count,
              all,
              ...(holder ? { assignedToId: holder } : {}),
            },
          },
          tx,
        );
      }
      return count;
    });
    return { removed };
  }

  /**
   * People who ring numbers: anyone with the Telemarketer role here. A Lead
   * Telemarketer hands numbers out and is never given any, whatever other
   * role they hold.
   */
  async telemarketers(organizationId: string) {
    const members = await this.prisma.user.findMany({
      where: {
        deletedAt: null,
        memberships: { some: { organizationId } },
        roles: {
          some: { organizationId, role: { name: TELEMARKETER_ROLE } },
          none: { organizationId, role: { name: LEAD_ROLE } },
        },
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        status: true,
      },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    });
    // Acquisition, Conversion or Retention: from where each person is placed.
    const teams = await teamsOf(
      this.prisma,
      organizationId,
      members.map((member) => member.id),
    );
    return members.map((member) => ({
      ...member,
      team: teams.get(member.id) ?? ('ACQUISITION' as Team),
    }));
  }

  private async assertTelemarketer(organizationId: string, userId: string) {
    const members = await this.telemarketers(organizationId);
    if (!members.some((member) => member.id === userId)) {
      throw new NotFoundException('That person is not a telemarketer here');
    }
  }
}
