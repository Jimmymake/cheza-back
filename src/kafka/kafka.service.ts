import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Consumer, EachMessagePayload, Kafka, Producer } from 'kafkajs';

export interface OutgoingMessage {
  key?: string;
  value: unknown;
  headers?: Record<string, string>;
}

@Injectable()
export class KafkaService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(KafkaService.name);
  private readonly kafka: Kafka;
  private readonly groupId: string;
  private readonly topicPrefix: string;
  private readonly topics: string[];
  private producer?: Producer;
  private readonly consumers: Consumer[] = [];
  private readonly timers: NodeJS.Timeout[] = [];

  constructor(configService: ConfigService) {
    this.kafka = new Kafka({
      clientId: configService.get<string>('kafka.clientId') ?? 'cheza-back',
      brokers: configService.get<string[]>('kafka.brokers') ?? [
        'localhost:9092',
      ],
    });
    this.groupId = configService.get<string>('kafka.groupId') ?? 'cheza-worker';
    this.topicPrefix =
      configService.get<string>('kafka.topicPrefix') ?? 'dev';
    this.topics =
      configService.get<string[]>('kafka.topics') ??
      ['auth.events', 'employee.events'];
  }

  async onModuleInit(): Promise<void> {
    try {
      this.producer = this.kafka.producer();
      await this.producer.connect();
      this.logger.log('Kafka producer connected');
    } catch (error) {
      this.logger.error('Kafka producer unavailable at startup', error as Error);
      this.producer = undefined;
    }

    await this.ensureTopics();
  }

  private async ensureTopics(): Promise<void> {
    const admin = this.kafka.admin();
    try {
      await admin.connect();
      const existing = new Set(await admin.listTopics());
      const names = this.topics.map((name) => this.topic(name));
      const missing = names.filter((name) => !existing.has(name));

      if (missing.length > 0) {
        await admin.createTopics({
          waitForLeaders: true,
          topics: missing.map((topic) => ({
            topic,
            numPartitions: 1,
            replicationFactor: 1,
          })),
        });
      }
      this.logger.log(`Kafka topics ready: ${names.join(', ')}`);
    } catch (error) {
      this.logger.error('Kafka topic setup failed', error as Error);
    } finally {
      await admin.disconnect().catch(() => undefined);
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.timers.forEach((timer) => clearTimeout(timer));
    await Promise.all(this.consumers.map((consumer) => consumer.disconnect()));
    await this.producer?.disconnect().catch(() => undefined);
  }

  topic(name: string): string {
    return `${this.topicPrefix}.${name}`;
  }

  async send(topic: string, messages: OutgoingMessage[]): Promise<void> {
    if (!this.producer) {
      this.producer = this.kafka.producer();
      await this.producer.connect();
    }

    await this.producer.send({
      topic: this.topic(topic),
      messages: messages.map((message) => ({
        key: message.key,
        value: JSON.stringify(message.value),
        headers: message.headers,
      })),
    });
  }

  async subscribe(
    topic: string,
    handler: (payload: EachMessagePayload) => Promise<void>,
  ): Promise<void> {
    const attempt = async (): Promise<void> => {
      const consumer = this.kafka.consumer({
        groupId: `${this.groupId}-${topic}`,
      });

      try {
        await consumer.connect();
        await consumer.subscribe({
          topic: this.topic(topic),
          fromBeginning: true,
        });
        await consumer.run({ eachMessage: handler });
        this.consumers.push(consumer);
        this.logger.log(`Subscribed to ${this.topic(topic)}`);
      } catch (error) {
        this.logger.error(
          `Kafka subscription failed for ${topic}; retrying in 3s`,
          error as Error,
        );
        await consumer.disconnect().catch(() => undefined);
        const timer = setTimeout(() => void attempt(), 3000);
        this.timers.push(timer);
      }
    };

    await attempt();
  }
}
