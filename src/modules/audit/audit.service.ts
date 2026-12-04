import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { RedisService } from '@/redis/redis.service';
import { AuthUser } from '@/types/auth-user.interface';
import {
  canonicalJson,
  newId,
  redact,
  sha256,
} from '@/common/utils/crypto';

export interface AuditLogInput {
  organizationId?: string | null;
  actorId?: string | null;
  actorEmail?: string | null;
  actorRole?: string | null;
  action: string;
  category: string;
  targetType?: string | null;
  targetId?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  correlationId?: string;
  metadata?: unknown;
}

export interface AuditQuery {
  organizationId?: string;
  actorId?: string;
  action?: string;
  category?: string;
  targetType?: string;
  targetId?: string;
  from?: Date;
  to?: Date;
  hideRoutine?: boolean;
  page?: number;
  limit?: number;
}

/** Written on every session renewal; they drown out everything else. */
const ROUTINE_ACTIONS = ['auth.refreshed'];

/**
 * Which audit areas a permission opens. Someone who is not a Super Admin sees
 * their own entries plus every area one of their permissions unlocks.
 *
 * Leads and calls need the `:all` permission on purpose: a telemarketer with
 * plain `lead:read` must never see what other telemarketers did.
 */
const PERMISSION_CATEGORIES: Record<string, string[]> = {
  'salary:read': ['salary'],
  'payroll:read': ['payroll'],
  'finance:report:read': ['finance'],
  'lead:read:all': ['lead'],
  'call:read:all': ['call'],
  'campaign:manage': ['campaign'],
  // Like leads: plain `ticket:read` shows a person only their own tickets.
  'ticket:read:all': ['ticket', 'ticket_comment'],
  'device:read': ['device'],
  'asset:read': ['asset'],
  'security:event:read': ['security'],
  'tech:report:read': ['tech'],
  'auth:report:read': ['auth'],
  'employee:read:all': ['employee'],
  'department:read': ['department'],
  'designation:read': ['designation'],
  'user:read': ['user', 'role', 'permission'],
};

@Injectable()
export class AuditService {
  private readonly genesisHash: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    configService: ConfigService,
  ) {
    this.genesisHash =
      configService.get<string>('auditGenesisHash') ??
      '0'.repeat(64);
  }

  async log(input: AuditLogInput, tx?: Prisma.TransactionClient): Promise<void> {
    const client = tx ?? this.prisma;
    const occurredAt = new Date();
    const correlationId = input.correlationId ?? newId();
    const metadata = redact(input.metadata ?? null) as Prisma.InputJsonValue;

    const previous = await client.auditLog.findFirst({
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      select: { hash: true },
    });

    const previousHash = previous?.hash ?? this.genesisHash;
    const hash = sha256(
      previousHash +
        canonicalJson({
          organizationId: input.organizationId ?? null,
          occurredAt: occurredAt.toISOString(),
          actorId: input.actorId ?? null,
          action: input.action,
          category: input.category,
          targetType: input.targetType ?? null,
          targetId: input.targetId ?? null,
          metadata,
        }),
    );

    await client.auditLog.create({
      data: {
        organizationId: input.organizationId ?? null,
        occurredAt,
        actorId: input.actorId ?? null,
        actorEmail: input.actorEmail ?? null,
        actorRole: input.actorRole ?? null,
        action: input.action,
        category: input.category,
        targetType: input.targetType ?? null,
        targetId: input.targetId ?? null,
        ipAddress: input.ipAddress ?? null,
        userAgent: input.userAgent ?? null,
        correlationId,
        metadata,
        previousHash,
        hash,
      },
    });

    if (input.organizationId) {
      await this.redis.publish(`realtime:audit:${input.organizationId}`, {
        action: input.action,
        category: input.category,
        occurredAt: occurredAt.toISOString(),
        actorEmail: input.actorEmail ?? null,
      });
    }
  }

  async findAll(query: AuditQuery, user: AuthUser) {
    const where: Prisma.AuditLogWhereInput = {};
    const isGlobalAdmin = user.roles.includes('SUPER_ADMIN');

    if (isGlobalAdmin) {
      if (query.organizationId) {
        where.organizationId = query.organizationId;
      }
    } else {
      where.organizationId = user.organizationId;
      // `audit:read:all` opens the whole organization's log.
      if (!user.permissions.includes('audit:read:all')) {
        const categories = new Set<string>();
        for (const permission of user.permissions) {
          for (const category of PERMISSION_CATEGORIES[permission] ?? []) {
            categories.add(category);
          }
        }
        where.OR = [
          { category: { in: [...categories] } },
          { actorId: user.userId },
        ];
      }
    }

    if (query.actorId) where.actorId = query.actorId;
    if (query.action || query.hideRoutine) {
      where.action = {
        ...(query.action
          ? { contains: query.action, mode: 'insensitive' as const }
          : {}),
        ...(query.hideRoutine ? { notIn: ROUTINE_ACTIONS } : {}),
      };
    }
    if (query.category) where.category = query.category;
    if (query.targetType) where.targetType = query.targetType;
    if (query.targetId) where.targetId = query.targetId;
    if (query.from || query.to) {
      where.occurredAt = {
        ...(query.from ? { gte: query.from } : {}),
        ...(query.to ? { lte: query.to } : {}),
      };
    }

    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 50));

    const [items, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        // Who did it, by name: the row itself only keeps the user id.
        include: {
          actor: { select: { firstName: true, lastName: true, email: true } },
        },
      }),
      this.prisma.auditLog.count({ where }),
    ]);

    return {
      data: items,
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }
}
