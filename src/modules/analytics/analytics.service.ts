import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/prisma/prisma.service';
import { RedisService } from '@/redis/redis.service';
import { AuthUser } from '@/types/auth-user.interface';
import { startOfDayUtc } from '@/common/utils/crypto';

export const V1_METRIC_KEYS = [
  'active_users_today',
  'logins_by_hour',
  'login_failures_today',
  'refresh_reuse_detected_today',
] as const;

@Injectable()
export class AnalyticsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  async overview(user: AuthUser) {
    return this.security(user.organizationId);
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
