import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import configuration from '@/config/configuration';
import { envValidationSchema } from '@/config/env.validation';
import { KafkaModule } from '@/kafka/kafka.module';
import { PrismaModule } from '@/prisma/prisma.module';
import { RedisModule } from '@/redis/redis.module';
import { AnalyticsConsumer } from '@/modules/analytics/analytics.consumer';
import { AnalyticsService } from '@/modules/analytics/analytics.service';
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
  ],
})
export class WorkerModule {}
