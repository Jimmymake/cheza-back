import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaService } from '@/prisma/prisma.service';
import { KafkaService } from '@/kafka/kafka.service';

@Injectable()
export class OutboxPublisherService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OutboxPublisherService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly kafka: KafkaService,
  ) {}

  onModuleInit(): void {
    void this.loop();
  }

  onModuleDestroy(): void {
    if (this.timer) clearTimeout(this.timer);
  }

  private async loop(): Promise<void> {
    try {
      await this.publishBatch();
    } catch (error) {
      this.logger.error('Outbox publish cycle failed', error as Error);
    } finally {
      this.timer = setTimeout(() => void this.loop(), 1000);
    }
  }

  async publishBatch(): Promise<number> {
    if (this.running) return 0;
    this.running = true;

    try {
      const events = await this.prisma.outboxEvent.findMany({
        where: { publishedAt: null },
        orderBy: { createdAt: 'asc' },
        take: 100,
      });

      let published = 0;

      for (const event of events) {
        try {
          await this.kafka.send(event.topic, [
            {
              key: event.eventKey,
              value: event.payload,
              headers: {
                eventId: event.id,
                eventType: event.eventType,
                organizationId: event.organizationId ?? '',
              },
            },
          ]);

          await this.prisma.outboxEvent.update({
            where: { id: event.id },
            data: { publishedAt: new Date() },
          });
          published += 1;
        } catch (error) {
          await this.prisma.outboxEvent.update({
            where: { id: event.id },
            data: {
              attempts: { increment: 1 },
              lastError:
                error instanceof Error ? error.message : 'Unknown publish error',
            },
          });
        }
      }

      return published;
    } finally {
      this.running = false;
    }
  }
}
