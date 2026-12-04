import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import configuration from '@/config/configuration';
import { envValidationSchema } from '@/config/env.validation';
import { KafkaModule } from '@/kafka/kafka.module';
import { PrismaModule } from '@/prisma/prisma.module';
import { RedisModule } from '@/redis/redis.module';
import { AnalyticsConsumer } from '@/modules/analytics/analytics.consumer';
import { AnalyticsService } from '@/modules/analytics/analytics.service';
import { LeadTrackingService } from '@/modules/leads/lead-tracking.service';
import { PlatformService } from '@/modules/platform/platform.service';
import { OutboxPublisherService } from '@/modules/outbox/publisher.service';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
      validationSchema: envValidationSchema,
    }),
    PrismaModule,
    RedisModule,
    KafkaModule,
  ],
  providers: [
    AnalyticsService,
    AnalyticsConsumer,
    OutboxPublisherService,
    // Watches called numbers on the ChezaScore platform. The API process
    // loads it too; a Redis lock keeps the two from running it at once.
    PlatformService,
    LeadTrackingService,
  ],
})
export class WorkerModule {}
