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
      // Everyone sees only what they did themselves. `audit:read:all`, which
      // a Super Admin can give to a role or a person, opens the whole
      // organization's log.
      if (!user.permissions.includes('audit:read:all')) {
        where.actorId = user.userId;
      }
    }

    // Filtering by person only widens nothing: someone limited to their own
    // entries stays limited to them.
    if (query.actorId && where.actorId === undefined) {
      where.actorId = query.actorId;
    }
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
