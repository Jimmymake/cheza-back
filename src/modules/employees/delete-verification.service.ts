import { randomInt, timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { sha256 } from '@/common/utils/crypto';
import { MailService } from '@/modules/mail/mail.service';
import { PrismaService } from '@/prisma/prisma.service';
import { RedisService } from '@/redis/redis.service';
import { AuthUser } from '@/types/auth-user.interface';

/** How long an emailed code stays valid. */
export const DELETE_CODE_TTL_SECONDS = 10 * 60;
/** How soon another code can be requested for the same employee. */
export const DELETE_CODE_RESEND_SECONDS = 60;
/** Wrong guesses allowed before the code is thrown away. */
export const DELETE_CODE_MAX_ATTEMPTS = 5;

interface StoredCode {
  hash: string;
  issuedAt: number;
}

export interface DeleteTarget {
  id: string;
  firstName: string;
  lastName: string;
  employeeNumber: string;
}

/**
 * The second step of deleting an employee: a one-time code emailed to the
 * person doing the delete. A code works for one employee, for the user who
 * asked for it, once. Only its hash is kept, in Redis, and it expires.
 */
@Injectable()
export class DeleteVerificationService {
  private readonly logger = new Logger(DeleteVerificationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly mail: MailService,
  ) {}

  /** Emails a fresh code to the acting user. */
  async send(target: DeleteTarget, actor: AuthUser) {
    const key = this.key(actor, target.id);
    const previous = await this.read(key);
    if (previous) {
      const wait =
        DELETE_CODE_RESEND_SECONDS -
        Math.floor((Date.now() - previous.issuedAt) / 1000);
      if (wait > 0) {
        throw new HttpException(
          {
            code: 'DELETE_CODE_RECENTLY_SENT',
            message: `A code was just sent. Try again in ${wait} seconds.`,
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }

    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: actor.userId },
      select: { email: true, firstName: true },
    });

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const stored: StoredCode = {
      hash: this.hash(key, code),
      issuedAt: Date.now(),
    };
    await this.redis.set(key, JSON.stringify(stored), DELETE_CODE_TTL_SECONDS);
    await this.redis.del(this.attemptsKey(key));

    try {
      await this.mail.send({
        to: user.email,
        subject: `Your code to delete ${target.firstName} ${target.lastName}`,
        heading: 'Confirm deleting an employee',
        code,
        body: [
          `Hello ${user.firstName},`,
          '',
          `You asked to delete the employee ${target.firstName} ${target.lastName} (${target.employeeNumber}).`,
          'Enter this code to confirm:',
          '',
          code,
          '',
          `The code works once and is valid for ${DELETE_CODE_TTL_SECONDS / 60} minutes.`,
          'If you did not ask for this, do not share the code and change your password.',
        ].join('\n'),
      });
    } catch {
      // Without the email the code is useless; drop it so a retry is not
      // blocked by the resend wait. The code itself is never logged.
      await this.redis.del(key);
      this.logger.warn('Delete confirmation email could not be sent');
      throw new ServiceUnavailableException({
        code: 'DELETE_CODE_NOT_SENT',
        message: 'The confirmation email could not be sent. Try again.',
      });
    }

    return {
      sentTo: maskEmail(user.email),
      expiresInSeconds: DELETE_CODE_TTL_SECONDS,
      resendInSeconds: DELETE_CODE_RESEND_SECONDS,
    };
  }

  /** Throws unless `code` is the live code for this user and employee. */
  async verify(employeeId: string, code: string, actor: AuthUser) {
    const key = this.key(actor, employeeId);
    const stored = await this.read(key);
    if (!stored) {
      throw new BadRequestException({
        code: 'DELETE_CODE_EXPIRED',
        message: 'This code has expired. Request a new one.',
      });
    }

    const attemptsKey = this.attemptsKey(key);
    const attempts = await this.redis.incr(attemptsKey);
    if (attempts === 1) {
      await this.redis.expire(attemptsKey, DELETE_CODE_TTL_SECONDS);
    }
    if (attempts > DELETE_CODE_MAX_ATTEMPTS) {
      await this.redis.del(key, attemptsKey);
      throw new BadRequestException({
        code: 'DELETE_CODE_EXPIRED',
        message: 'Too many wrong codes. Request a new one.',
      });
    }

    const expected = Buffer.from(stored.hash, 'hex');
    const given = Buffer.from(this.hash(key, code), 'hex');
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
      throw new BadRequestException({
        code: 'DELETE_CODE_INVALID',
        message: 'That code is not correct.',
      });
    }
  }

  /** Called once the delete has gone through, so the code cannot be reused. */
  async consume(employeeId: string, actor: AuthUser): Promise<void> {
    const key = this.key(actor, employeeId);
    await this.redis.del(key, this.attemptsKey(key));
  }

  private key(actor: AuthUser, employeeId: string): string {
    return `employee-delete-code:${actor.organizationId}:${actor.userId}:${employeeId}`;
  }

  private attemptsKey(key: string): string {
    return `${key}:attempts`;
  }

  private hash(key: string, code: string): string {
    return sha256(`${key}:${code}`);
  }

  private async read(key: string): Promise<StoredCode | null> {
    const raw = await this.redis.get(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as StoredCode;
    } catch {
      return null;
    }
  }
}

/** j***@example.com: enough to recognise the inbox, not the whole address. */
export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!domain) return '***';
  return `${local.slice(0, 1)}***@${domain}`;
}
