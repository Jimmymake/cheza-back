import { randomInt, timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { sha256 } from '@/common/utils/crypto';
import { MailService } from '@/modules/mail/mail.service';
import { RedisService } from '@/redis/redis.service';

export type CheckAction = 'IN' | 'OUT';

const CODE_TTL_SECONDS = 10 * 60;
const MAX_ATTEMPTS = 5;
const RESEND_AFTER_SECONDS = 30;

interface Pending {
  codeHash: string;
  attempts: number;
  sentAt: number;
}

function maskEmail(email: string): string {
  const [name, domain] = email.split('@');
  return `${name.slice(0, 1)}•••@${domain ?? ''}`;
}

/**
 * The six-digit code that proves a check-in or check-out is the person's
 * own: it goes to their email and works once, for ten minutes. Everyone
 * needs it; it does not depend on two-step sign-in being switched on.
 */
@Injectable()
export class AttendanceCodeService {
  constructor(
    private readonly redis: RedisService,
    private readonly mail: MailService,
  ) {}

  /** Without email set up on the server no code can be sent, so none is asked. */
  required(): boolean {
    return this.mail.isConfigured();
  }

  async send(
    person: { userId: string; email: string; firstName: string },
    action: CheckAction,
  ) {
    const key = this.key(person.userId, action);
    const before = await this.load(key);
    if (before && (Date.now() - before.sentAt) / 1000 < RESEND_AFTER_SECONDS) {
      throw new HttpException(
        {
          code: 'ATTENDANCE_CODE_TOO_SOON',
          message: 'A code was just sent. Wait a little before asking again.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.redis.set(
      key,
      JSON.stringify({
        codeHash: this.hash(key, code),
        attempts: 0,
        sentAt: Date.now(),
      } satisfies Pending),
      CODE_TTL_SECONDS,
    );
    const doing = action === 'IN' ? 'check in' : 'check out';
    try {
      await this.mail.send({
        to: person.email,
        subject: `${code} is your code to ${doing}`,
        heading: action === 'IN' ? 'Your check-in code' : 'Your check-out code',
        code,
        body: [
          `Hello ${person.firstName},`,
          '',
          `Enter this code to ${doing}:`,
          '',
          code,
          '',
          `It works once and is valid for ${CODE_TTL_SECONDS / 60} minutes.`,
          `If you did not just try to ${doing}, tell your supervisor.`,
        ].join('\n'),
      });
    } catch {
      await this.redis.del(key);
      throw new ServiceUnavailableException({
        code: 'ATTENDANCE_CODE_SEND_FAILED',
        message: 'We could not email your code. Please try again in a moment.',
      });
    }
    return {
      sentTo: maskEmail(person.email),
      expiresInSeconds: CODE_TTL_SECONDS,
    };
  }

  /** Passes silently when the code is right; it cannot be used again. */
  async verify(userId: string, action: CheckAction, code: string) {
    const key = this.key(userId, action);
    const pending = await this.load(key);
    if (!pending) {
      throw new BadRequestException({
        code: 'ATTENDANCE_CODE_EXPIRED',
        message: 'That code is no longer valid. Ask for a new one.',
      });
    }
    const given = Buffer.from(this.hash(key, code), 'hex');
    const expected = Buffer.from(pending.codeHash, 'hex');
    if (given.length === expected.length && timingSafeEqual(given, expected)) {
      await this.redis.del(key);
      return;
    }
    const attempts = pending.attempts + 1;
    if (attempts >= MAX_ATTEMPTS) {
      await this.redis.del(key);
      throw new BadRequestException({
        code: 'ATTENDANCE_CODE_EXPIRED',
        message: 'Too many wrong tries. Ask for a new code.',
      });
    }
    const left = Math.max(
      1,
      CODE_TTL_SECONDS - Math.floor((Date.now() - pending.sentAt) / 1000),
    );
    await this.redis.set(key, JSON.stringify({ ...pending, attempts }), left);
    throw new BadRequestException({
      code: 'ATTENDANCE_CODE_INVALID',
      message: 'That code is not right. Check the email and try again.',
    });
  }

  private async load(key: string): Promise<Pending | null> {
    const raw = await this.redis.get(key);
    return raw ? (JSON.parse(raw) as Pending) : null;
  }

  private key(userId: string, action: CheckAction): string {
    return `attendance:code:${userId}:${action}`;
  }

  private hash(key: string, code: string): string {
    return sha256(`${key}:${code}`);
  }
}
