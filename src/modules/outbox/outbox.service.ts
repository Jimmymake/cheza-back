import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { newId } from '@/common/utils/crypto';

export interface EnqueueEventInput {
  organizationId?: string | null;
  topic: string;
  eventType: string;
  eventKey: string;
  payload: Record<string, unknown>;
  actorId?: string | null;
  correlationId?: string;
  occurredAt?: Date;
}

@Injectable()
export class OutboxService {
  constructor(private readonly prisma: PrismaService) {}

  async enqueue(
    input: EnqueueEventInput,
    tx?: Prisma.TransactionClient,
  ): Promise<string> {
    const client = tx ?? this.prisma;
    const id = newId();
    const occurredAt = input.occurredAt ?? new Date();

    const envelope = {
      id,
      type: input.eventType,
      version: 1,
      topic: input.topic,
      occurredAt: occurredAt.toISOString(),
      organizationId: input.organizationId ?? null,
      actorId: input.actorId ?? null,
      correlationId: input.correlationId ?? null,
      key: input.eventKey,
      payload: input.payload,
    };

    await client.outboxEvent.create({
      data: {
        id,
        organizationId: input.organizationId ?? null,
        topic: input.topic,
        eventKey: input.eventKey,
        eventType: input.eventType,
        version: 1,
        payload: envelope as Prisma.InputJsonValue,
        occurredAt,
      },
    });

    return id;
  }
}
