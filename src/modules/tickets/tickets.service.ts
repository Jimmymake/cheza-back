import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, TicketStatus } from '@prisma/client';
import { AuditService } from '@/modules/audit/audit.service';
import { normalizePhone } from '@/modules/leads/phone.util';
import { PrismaService } from '@/prisma/prisma.service';
import { AuthUser } from '@/types/auth-user.interface';
import {
  CreateTicketDto,
  TicketQueryDto,
  UpdateTicketDto,
} from './dto/ticket.dto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const person = { select: { id: true, firstName: true, lastName: true } } as const;

// Urgent first, then the ones waiting longest.
const LIST_ORDER: Prisma.TicketOrderByWithRelationInput[] = [
  { priority: 'desc' },
  { createdAt: 'asc' },
  { id: 'asc' },
];

/** TKT-0001, counted per organization. */
export function formatTicketNumber(sequence: number): string {
  return `TKT-${String(sequence).padStart(4, '0')}`;
}

/** Support (and Super Admin) see every ticket; anyone else only their own. */
function seesAll(user: AuthUser): boolean {
  return (
    user.roles.includes('SUPER_ADMIN') ||
    user.permissions.includes('ticket:read:all')
  );
}

type WithSequence = { sequence: number };
function numbered<T extends WithSequence>(ticket: T): T & { number: string } {
  return { ...ticket, number: formatTicketNumber(ticket.sequence) };
}

@Injectable()
export class TicketsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Tickets the caller may see: all of them, or the ones they raised or were
   * given. A telemarketer never sees a ticket another telemarketer raised.
   */
  private scope(user: AuthUser): Prisma.TicketWhereInput {
    return {
      organizationId: user.organizationId,
      ...(seesAll(user)
        ? {}
        : { OR: [{ createdById: user.userId }, { assignedToId: user.userId }] }),
    };
  }

  private filter(query: TicketQueryDto, user: AuthUser): Prisma.TicketWhereInput {
    const and: Prisma.TicketWhereInput[] = [this.scope(user)];

    if (query.status) and.push({ status: query.status });
    if (query.priority) and.push({ priority: query.priority });
    if (query.category) and.push({ category: query.category });

    if (query.assignedTo === 'me') and.push({ assignedToId: user.userId });
    else if (query.assignedTo === 'unassigned') and.push({ assignedToId: null });
    else if (query.assignedTo) {
      if (!UUID.test(query.assignedTo)) {
        throw new BadRequestException(
          'assignedTo must be "me", "unassigned" or a user id',
        );
      }
      and.push({ assignedToId: query.assignedTo });
    }

    const search = query.search?.trim();
    if (search) {
      const or: Prisma.TicketWhereInput[] = [
        { subject: { contains: search, mode: 'insensitive' } },
        { playerName: { contains: search, mode: 'insensitive' } },
      ];
      const ticketNumber = /^(?:tkt-?)?0*(\d{1,9})$/i.exec(search);
      if (ticketNumber) or.push({ sequence: Number(ticketNumber[1]) });
      // People search the way they dial: 0712... is stored as 254712...
      const digits = search.replace(/\D/g, '').replace(/^0/, '');
      if (digits.length >= 3 && /^[\d\s+()-]+$/.test(search)) {
        or.push({ playerPhone: { contains: digits } });
      }
      and.push({ OR: or });
    }
    return { AND: and };
  }

  async findAll(query: TicketQueryDto, user: AuthUser) {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 25));
    const where = this.filter(query, user);

    const [items, total] = await Promise.all([
      this.prisma.ticket.findMany({
        where,
        include: {
          createdBy: person,
          assignedTo: person,
          _count: { select: { comments: true } },
        },
        orderBy: LIST_ORDER,
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.ticket.count({ where }),
    ]);

    return {
      data: items.map(numbered),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  /** Counts for the cards above the list, within what the caller may see. */
  async summary(user: AuthUser) {
    const scope = this.scope(user);
    const [byStatus, mine, unassigned] = await Promise.all([
      this.prisma.ticket.groupBy({
        by: ['status'],
        where: scope,
        _count: { _all: true },
      }),
      this.prisma.ticket.count({
        where: {
          AND: [
            scope,
            { assignedToId: user.userId },
            { status: { in: [TicketStatus.OPEN, TicketStatus.IN_PROGRESS] } },
          ],
        },
      }),
      this.prisma.ticket.count({
        where: {
          AND: [
            scope,
            { assignedToId: null },
            { status: { in: [TicketStatus.OPEN, TicketStatus.IN_PROGRESS] } },
          ],
        },
      }),
    ]);
    const count = (status: TicketStatus) =>
      byStatus.find((row) => row.status === status)?._count._all ?? 0;

    return {
      open: count(TicketStatus.OPEN),
      inProgress: count(TicketStatus.IN_PROGRESS),
      resolved: count(TicketStatus.RESOLVED),
      closed: count(TicketStatus.CLOSED),
      assignedToMe: mine,
      unassigned,
      seesAll: seesAll(user),
    };
  }

  async findOne(id: string, user: AuthUser) {
    const ticket = await this.prisma.ticket.findFirst({
      where: { AND: [this.scope(user), { id }] },
      include: {
        createdBy: person,
        assignedTo: person,
        comments: { orderBy: { createdAt: 'asc' }, include: { author: person } },
      },
    });
    if (!ticket) throw new NotFoundException('Ticket not found');
    return numbered(ticket);
  }

  async create(dto: CreateTicketDto, user: AuthUser) {
    const playerPhone = normalizePhone(dto.playerPhone);
    if (!playerPhone) {
      throw new BadRequestException({
        code: 'INVALID_PHONE',
        message: 'Enter a valid phone number for the player',
      });
    }

    // The number is the next one for the organization. Two people raising a
    // ticket at the same moment would pick the same number, so try again.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const last = await this.prisma.ticket.aggregate({
        where: { organizationId: user.organizationId },
        _max: { sequence: true },
      });
      try {
        const ticket = await this.prisma.$transaction(async (tx) => {
          const created = await tx.ticket.create({
            data: {
              organizationId: user.organizationId,
              sequence: (last._max.sequence ?? 0) + 1,
              playerPhone,
              playerName: dto.playerName?.trim() || null,
              category: dto.category,
              priority: dto.priority,
              subject: dto.subject.trim(),
              description: dto.description.trim(),
              createdById: user.userId,
            },
            include: { createdBy: person, assignedTo: person },
          });
          await this.audit.log(
            {
              organizationId: user.organizationId,
              actorId: user.userId,
              action: 'ticket.created',
              category: 'ticket',
              targetType: 'ticket',
              targetId: created.id,
              correlationId: user.requestId,
              metadata: {
                number: formatTicketNumber(created.sequence),
                category: created.category,
                priority: created.priority,
              },
            },
            tx,
          );
          return created;
        });
        return numbered(ticket);
      } catch (error) {
        const clash =
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002';
        if (!clash) throw error;
      }
    }
    throw new ConflictException('Could not number the ticket, please try again');
  }

  /** Status (open, in progress, resolved), priority and category. */
  async update(id: string, dto: UpdateTicketDto, user: AuthUser) {
    const ticket = await this.load(id, user);
    if (ticket.status === TicketStatus.CLOSED) {
      throw new BadRequestException({
        code: 'TICKET_CLOSED',
        message: 'This ticket is closed. Reopen it to make changes.',
      });
    }

    const data: Prisma.TicketUncheckedUpdateInput = {};
    if (dto.priority && dto.priority !== ticket.priority) data.priority = dto.priority;
    if (dto.category && dto.category !== ticket.category) data.category = dto.category;

    const resolution = dto.resolution?.trim();
    if (dto.status && dto.status !== ticket.status) {
      if (dto.status === TicketStatus.RESOLVED) {
        if (!resolution && !ticket.resolution) {
          throw new BadRequestException({
            code: 'RESOLUTION_REQUIRED',
            message: 'Say how the problem was solved before marking it resolved',
          });
        }
        data.resolvedAt = new Date();
      } else {
        data.resolvedAt = null;
      }
      data.status = dto.status;
    }
    if (resolution) data.resolution = resolution;

    if (Object.keys(data).length === 0) return this.findOne(id, user);

    await this.prisma.$transaction(async (tx) => {
      await tx.ticket.update({ where: { id }, data });
      await this.audit.log(
        {
          organizationId: user.organizationId,
          actorId: user.userId,
          action:
            data.status === TicketStatus.RESOLVED
              ? 'ticket.resolved'
              : 'ticket.updated',
          category: 'ticket',
          targetType: 'ticket',
          targetId: id,
          correlationId: user.requestId,
          metadata: {
            number: formatTicketNumber(ticket.sequence),
            status: data.status,
            priority: data.priority,
            category: data.category,
          },
        },
        tx,
      );
    });
    return this.findOne(id, user);
  }

  async assign(id: string, userId: string | null, user: AuthUser) {
    const ticket = await this.load(id, user);
    if (ticket.status === TicketStatus.CLOSED) {
      throw new BadRequestException({
        code: 'TICKET_CLOSED',
        message: 'This ticket is closed. Reopen it to assign it.',
      });
    }
    if (userId) {
      const agents = await this.agents(user);
      if (!agents.some((agent) => agent.id === userId)) {
        throw new BadRequestException({
          code: 'NOT_AN_AGENT',
          message: 'That person cannot work tickets in this organization',
        });
      }
    }
    if (ticket.assignedToId === userId) return this.findOne(id, user);

    await this.prisma.$transaction(async (tx) => {
      await tx.ticket.update({
        where: { id },
        data: {
          assignedToId: userId,
          // Giving an open ticket to someone means work has started.
          ...(userId && ticket.status === TicketStatus.OPEN
            ? { status: TicketStatus.IN_PROGRESS }
            : {}),
        },
      });
      await this.audit.log(
        {
          organizationId: user.organizationId,
          actorId: user.userId,
          action: userId ? 'ticket.assigned' : 'ticket.unassigned',
          category: 'ticket',
          targetType: 'ticket',
          targetId: id,
          correlationId: user.requestId,
          metadata: {
            number: formatTicketNumber(ticket.sequence),
            fromUserId: ticket.assignedToId,
            toUserId: userId,
          },
        },
        tx,
      );
    });
    return this.findOne(id, user);
  }

  async close(id: string, user: AuthUser) {
    const ticket = await this.load(id, user);
    if (ticket.status === TicketStatus.CLOSED) return this.findOne(id, user);
    return this.setClosed(ticket, true, user);
  }

  async reopen(id: string, user: AuthUser) {
    const ticket = await this.load(id, user);
    if (
      ticket.status !== TicketStatus.CLOSED &&
      ticket.status !== TicketStatus.RESOLVED
    ) {
      return this.findOne(id, user);
    }
    return this.setClosed(ticket, false, user);
  }

  private async setClosed(
    ticket: { id: string; sequence: number },
    closed: boolean,
    user: AuthUser,
  ) {
    await this.prisma.$transaction(async (tx) => {
      await tx.ticket.update({
        where: { id: ticket.id },
        data: closed
          ? { status: TicketStatus.CLOSED, closedAt: new Date() }
          : { status: TicketStatus.OPEN, closedAt: null, resolvedAt: null },
      });
      await this.audit.log(
        {
          organizationId: user.organizationId,
          actorId: user.userId,
          action: closed ? 'ticket.closed' : 'ticket.reopened',
          category: 'ticket',
          targetType: 'ticket',
          targetId: ticket.id,
          correlationId: user.requestId,
          metadata: { number: formatTicketNumber(ticket.sequence) },
        },
        tx,
      );
    });
    return this.findOne(ticket.id, user);
  }

  async comment(id: string, body: string, user: AuthUser) {
    const ticket = await this.load(id, user);
    const text = body.trim();
    if (!text) throw new BadRequestException('Write a comment first');

    await this.prisma.$transaction(async (tx) => {
      const comment = await tx.ticketComment.create({
        data: { ticketId: id, authorId: user.userId, body: text },
      });
      // A comment counts as activity on the ticket.
      await tx.ticket.update({ where: { id }, data: { updatedAt: new Date() } });
      await this.audit.log(
        {
          organizationId: user.organizationId,
          actorId: user.userId,
          action: 'ticket_comment.created',
          category: 'ticket_comment',
          targetType: 'ticket',
          targetId: id,
          correlationId: user.requestId,
          metadata: {
            number: formatTicketNumber(ticket.sequence),
            commentId: comment.id,
          },
        },
        tx,
      );
    });
    return this.findOne(id, user);
  }

  /**
   * People a ticket can be given to: active members whose role, or a personal
   * grant, lets them work tickets (`ticket:update`), plus Super Admins.
   */
  async agents(user: AuthUser) {
    const organizationId = user.organizationId;
    const inOrg = { OR: [{ organizationId }, { organizationId: null }] };
    const denied = await this.prisma.userPermission.findMany({
      where: { ...inOrg, effect: 'DENY', permission: { key: 'ticket:update' } },
      select: { userId: true },
    });

    return this.prisma.user.findMany({
      where: {
        status: 'ACTIVE',
        memberships: { some: { organizationId, status: 'ACTIVE' } },
        OR: [
          { roles: { some: { ...inOrg, role: { name: 'SUPER_ADMIN' } } } },
          {
            id: { notIn: denied.map((row) => row.userId) },
            OR: [
              {
                roles: {
                  some: {
                    ...inOrg,
                    role: {
                      permissions: {
                        some: { permission: { key: 'ticket:update' } },
                      },
                    },
                  },
                },
              },
              {
                permissionOverrides: {
                  some: {
                    ...inOrg,
                    effect: 'GRANT',
                    permission: { key: 'ticket:update' },
                  },
                },
              },
            ],
          },
        ],
      },
      select: { id: true, firstName: true, lastName: true },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    });
  }

  private async load(id: string, user: AuthUser) {
    const ticket = await this.prisma.ticket.findFirst({
      where: { AND: [this.scope(user), { id }] },
      select: {
        id: true,
        sequence: true,
        status: true,
        priority: true,
        category: true,
        resolution: true,
        assignedToId: true,
      },
    });
    if (!ticket) throw new NotFoundException('Ticket not found');
    return ticket;
  }
}
