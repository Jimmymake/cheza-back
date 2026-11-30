import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { EachMessagePayload } from 'kafkajs';
import { KafkaService } from '@/kafka/kafka.service';
import { PrismaService } from '@/prisma/prisma.service';
import { AnalyticsService } from './analytics.service';

const CONSUMER_NAME = 'analytics-security-v1';

@Injectable()
export class AnalyticsConsumer implements OnModuleInit {
  private readonly logger = new Logger(AnalyticsConsumer.name);

  constructor(
    private readonly kafka: KafkaService,
    private readonly prisma: PrismaService,
    private readonly analytics: AnalyticsService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.kafka.subscribe('auth.events', (payload) =>
      this.handle(payload),
    );
  }

  private async handle(payload: EachMessagePayload): Promise<void> {
    const raw = payload.message.value;
    if (!raw) return;

    let event: Record<string, any>;
    try {
      event = JSON.parse(raw.toString()) as Record<string, any>;
    } catch {
      return;
    }

    const eventId = event.id as string | undefined;
    if (!eventId) return;

    try {
      await this.prisma.processedEvent.create({
        data: { id: eventId, consumerName: CONSUMER_NAME },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        return;
      }
      throw error;
    }

    const organizationId = event.organizationId as string | null | undefined;
    if (!organizationId) return;

    switch (event.type) {
      case 'auth.login_success':
        await this.analytics.increment(
          organizationId,
          'active_users_today',
          'all',
        );
        await this.analytics.increment(
          organizationId,
          'logins_by_hour',
          'all',
        );
        break;
      case 'auth.login_failed':
        await this.analytics.increment(
          organizationId,
          'login_failures_today',
          'all',
        );
        break;
      case 'auth.refresh_reuse_detected':
        await this.analytics.increment(
          organizationId,
          'refresh_reuse_detected_today',
          'all',
        );
        break;
      default:
        break;
    }

    this.logger.debug(`Processed ${event.type}`);
  }
}
