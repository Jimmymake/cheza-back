import { ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '@/prisma/prisma.service';
import { RedisService } from '@/redis/redis.service';

const PERM_CACHE_TTL = 300;

@Injectable()
export class RbacService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  private cacheKey(userId: string, organizationId: string): string {
    return `auth:user:perms:${userId}:${organizationId}`;
  }

  async ensureMembership(userId: string, organizationId: string): Promise<void> {
    const membership = await this.prisma.organizationUser.findFirst({
      where: {
        userId,
        organizationId,
        status: 'ACTIVE',
        organization: { status: 'ACTIVE' },
      },
      select: { id: true },
    });

    if (!membership) {
      throw new ForbiddenException({
        code: 'ORGANIZATION_ACCESS_DENIED',
        message: 'You are not an active member of this organization',
      });
    }
  }

  async getRoleNames(userId: string, organizationId: string): Promise<string[]> {
    const assignments = await this.prisma.userRole.findMany({
      where: {
        userId,
        OR: [{ organizationId }, { organizationId: null }],
      },
      include: { role: true },
    });

    return assignments.map((assignment) => assignment.role.name);
  }

  async getEffectivePermissions(
    userId: string,
    organizationId: string,
  ): Promise<string[]> {
    await this.ensureMembership(userId, organizationId);

    const key = this.cacheKey(userId, organizationId);
    const cached = await this.redis.get(key);
    if (cached) {
      try {
        return JSON.parse(cached) as string[];
      } catch {
        await this.redis.del(key);
      }
    }

    const roles = await this.getRoleNames(userId, organizationId);

    if (roles.includes('SUPER_ADMIN')) {
      const all = await this.prisma.permission.findMany({
        select: { key: true },
        orderBy: { key: 'asc' },
      });
      const permissions = all.map((permission) => permission.key);
      await this.redis.set(key, JSON.stringify(permissions), PERM_CACHE_TTL);
      return permissions;
    }

    const assignments = await this.prisma.userRole.findMany({
      where: {
        userId,
        OR: [{ organizationId }, { organizationId: null }],
      },
      select: { roleId: true },
    });
    const roleIds = assignments.map((assignment) => assignment.roleId);

    const rolePermissions = roleIds.length
      ? await this.prisma.rolePermission.findMany({
          where: { roleId: { in: roleIds } },
          include: { permission: { select: { key: true } } },
        })
      : [];

    const overrides = await this.prisma.userPermission.findMany({
      where: {
        userId,
        OR: [{ organizationId }, { organizationId: null }],
      },
      include: { permission: { select: { key: true } } },
    });

    const permissions = new Set(
      rolePermissions.map((item) => item.permission.key),
    );

    for (const override of overrides) {
      if (override.effect === 'GRANT') {
        permissions.add(override.permission.key);
      } else {
        permissions.delete(override.permission.key);
      }
    }

    const result = [...permissions].sort();
    await this.redis.set(key, JSON.stringify(result), PERM_CACHE_TTL);
    return result;
  }

  async invalidate(userId: string, organizationId: string): Promise<void> {
    await this.redis.del(this.cacheKey(userId, organizationId));
    await this.prisma.session.updateMany({
      where: { userId, organizationId, status: 'ACTIVE' },
      data: { permissionVer: { increment: 1 } },
    });
  }
}
