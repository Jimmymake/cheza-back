import { ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '@/prisma/prisma.service';
import { RedisService } from '@/redis/redis.service';
import { AuthUser } from '@/types/auth-user.interface';
import { startOfDayUtc } from '@/common/utils/crypto';
import type {
  OverviewPeriod,
  OverviewScope,
} from './dto/overview-query.dto';

export const V1_METRIC_KEYS = [
  'active_users_today',
  'logins_by_hour',
  'login_failures_today',
  'refresh_reuse_detected_today',
] as const;

function overviewPeriodStart(period: OverviewPeriod): Date {
  const now = new Date();
  const start = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );

  switch (period) {
    case 'day':
      return start;
    case 'week': {
      const daysSinceMonday = (start.getUTCDay() + 6) % 7;
      start.setUTCDate(start.getUTCDate() - daysSinceMonday);
      return start;
    }
    case 'month':
      start.setUTCDate(1);
      return start;
    case 'year':
      start.setUTCMonth(0, 1);
      return start;
  }
}

@Injectable()
export class AnalyticsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  async overview(
    user: AuthUser,
    period: OverviewPeriod = 'month',
    scope: OverviewScope = 'organization',
  ) {
    if (
      scope === 'all' &&
      !user.roles.includes('SUPER_ADMIN') &&
      !user.permissions.includes('analytics:read:all')
    ) {
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        message: 'Missing required permission: analytics:read:all',
      });
    }

    const organizationId = scope === 'all' ? null : user.organizationId;
    const organizationFilter = organizationId ? { organizationId } : {};
    const periodStart = overviewPeriodStart(period);
    const employeeFilter = { ...organizationFilter, deletedAt: null };
    const departmentFilter = { ...organizationFilter, isActive: true };
    const designationFilter = { ...organizationFilter, isActive: true };

    // A statistic is only for people who may open the page behind it, so
    // roles without the employee directory do not get its counts either.
    // Branches have no permission of their own yet and follow departments.
    const can = (permission: string) =>
      user.roles.includes('SUPER_ADMIN') ||
      user.permissions.includes(permission);
    const countPair = async (
      allowed: boolean,
      count: (createdBefore?: Date) => Promise<number>,
    ) =>
      allowed
        ? { value: await count(), previous: await count(periodStart) }
        : undefined;

    const [departments, employees, designations] = await Promise.all([
      countPair(can('department:read'), (before) =>
        this.prisma.department.count({
          where: before
            ? { ...departmentFilter, createdAt: { lt: before } }
            : departmentFilter,
        }),
      ),
      countPair(can('employee:read'), (before) =>
        this.prisma.employee.count({
          where: before
            ? { ...employeeFilter, createdAt: { lt: before } }
            : employeeFilter,
        }),
      ),
      countPair(can('designation:read'), (before) =>
        this.prisma.designation.count({
          where: before
            ? { ...designationFilter, createdAt: { lt: before } }
            : designationFilter,
        }),
      ),
    ]);

    return {
      data: {
        organizationId,
        generatedAt: new Date().toISOString(),
        period,
        stats: {
          ...(can('department:read')
            ? { branches: { value: 0, previous: 0 } }
            : {}),
          shifts: { value: 0, previous: 0 },
          ...(departments ? { departments } : {}),
          ...(designations ? { designations } : {}),
          ...(employees ? { employees } : {}),
          holidays: { value: 0, previous: 0 },
          messages: { value: 0, previous: 0 },
          pendingLeaves: { value: 0, previous: 0 },
        },
      },
    };
  }

  async security(organizationId: string, generatedBy?: AuthUser) {
    const snapshots = await this.prisma.analyticsSnapshot.findMany({
      where: {
        organizationId,
        metricKey: { in: [...V1_METRIC_KEYS] },
      },
      orderBy: { bucketAt: 'asc' },
    });

    const today = startOfDayUtc();
    const todayTime = today.getTime();

    const valueFor = (key: string): number =>
      snapshots
        .filter(
          (item) => item.metricKey === key && item.bucketAt.getTime() >= todayTime,
        )
        .reduce((sum, item) => sum + item.value, 0);

    const loginsByHour = snapshots
      .filter(
        (item) =>
          item.metricKey === 'logins_by_hour' &&
          item.bucketAt.getTime() >= todayTime,
      )
      .map((item) => ({
        bucketAt: item.bucketAt.toISOString(),
        value: item.value,
      }));

    return {
      data: {
        organizationId,
        generatedAt: new Date().toISOString(),
        requestedBy: generatedBy?.userId ?? null,
        metrics: {
          activeUsersToday: valueFor('active_users_today'),
          loginFailuresToday: valueFor('login_failures_today'),
          refreshReuseDetectedToday: valueFor(
            'refresh_reuse_detected_today',
          ),
          loginsByHour,
        },
      },
    };
  }

  async increment(
    organizationId: string,
    metricKey: string,
    dimension: string,
    value = 1,
  ) {
    const bucketAt =
      metricKey === 'logins_by_hour'
        ? new Date()
        : startOfDayUtc();

    if (metricKey === 'logins_by_hour') {
      bucketAt.setMinutes(0, 0, 0);
    }

    const snapshot = await this.prisma.analyticsSnapshot.upsert({
      where: {
        organizationId_metricKey_dimension_bucketAt: {
          organizationId,
          metricKey,
          dimension,
          bucketAt,
        },
      },
      create: {
        organizationId,
        metricKey,
        dimension,
        bucketAt,
        value,
      },
      update: {
        value: { increment: value },
      },
    });

    await this.redis.publish('realtime:metric', {
      organizationId,
      metricKey,
      dimension,
      value: snapshot.value,
      bucketAt: snapshot.bucketAt.toISOString(),
    });

    return snapshot;
  }
}
