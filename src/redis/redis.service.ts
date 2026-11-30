import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private readonly client: Redis;
  private readonly subscriptions: Redis[] = [];

  constructor(configService: ConfigService) {
    this.client = new Redis(configService.get<string>('redisUrl')!, {
      maxRetriesPerRequest: null,
    });
  }

  async onModuleInit(): Promise<void> {
    if (this.client.status === 'wait') {
      await this.client.connect();
    }
    this.logger.log('Redis connected');
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all(this.subscriptions.map((client) => client.quit()));
    await this.client.quit();
  }

  getClient(): Redis {
    return this.client;
  }

  async get(key: string): Promise<string | null> {
    return this.client.get(key);
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    if (ttlSeconds) {
      await this.client.set(key, value, 'EX', ttlSeconds);
    } else {
      await this.client.set(key, value);
    }
  }

  async del(...keys: string[]): Promise<void> {
    if (keys.length) await this.client.del(...keys);
  }

  async incr(key: string): Promise<number> {
    return this.client.incr(key);
  }

  async expire(key: string, ttlSeconds: number): Promise<void> {
    await this.client.expire(key, ttlSeconds);
  }

  async publish(channel: string, payload: unknown): Promise<void> {
    await this.client.publish(channel, JSON.stringify(payload));
  }

  async subscribe(
    channel: string,
    handler: (payload: any) => void,
  ): Promise<Redis> {
    const subscriber = this.client.duplicate();
    await subscriber.subscribe(channel);
    subscriber.on('message', (_channel, message) => {
      try {
        handler(JSON.parse(message));
      } catch (error) {
        this.logger.error(`Invalid payload on ${channel}`, error as Error);
      }
    });
    this.subscriptions.push(subscriber);
    return subscriber;
  }

  async psubscribe(
    pattern: string,
    handler: (channel: string, payload: any) => void,
  ): Promise<Redis> {
    const subscriber = this.client.duplicate();
    await subscriber.psubscribe(pattern);
    subscriber.on('pmessage', (_pattern, channel, message) => {
      try {
        handler(channel, JSON.parse(message));
      } catch (error) {
        this.logger.error(`Invalid payload on ${channel}`, error as Error);
      }
    });
    this.subscriptions.push(subscriber);
    return subscriber;
  }
}
