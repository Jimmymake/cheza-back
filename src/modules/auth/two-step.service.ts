import { randomInt, timingSafeEqual } from 'node:crypto';
import {
  HttpException,
  HttpStatus,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { newId, sha256 } from '@/common/utils/crypto';
import { MailService } from '@/modules/mail/mail.service';
import { RbacService } from '@/modules/rbac/rbac.service';
import { RedisService } from '@/redis/redis.service';

export const TWO_STEP_PERMISSION = 'auth:two_step';
/** How long a code works, how many wrong tries it survives, and how often a new one can be asked for. */
const CODE_TTL_SECONDS = 10 * 60;
const MAX_ATTEMPTS = 5;
const MAX_RESENDS = 3;
const RESEND_AFTER_SECONDS = 30;

interface Challenge {
  userId: string;
  organizationId: string;
  email: string;
  firstName: string;
  codeHash: string;
  attempts: number;
  resends: number;
  sentAt: number;
  expiresAt: number;
}

export interface TwoStepPrompt {
  challengeId: string;
  /** The address the code went to, mostly hidden: j•••@gmail.com. */
  sentTo: string;
  expiresInSeconds: number;
}

export type TwoStepOutcome =
  | { ok: true; userId: string; organizationId: string }
  | {
      ok: false;
      reason: 'expired' | 'wrong_code' | 'too_many_attempts';
      userId?: string;
      organizationId?: string;
    };

export function maskEmail(email: string): string {
  const [name, domain] = email.split('@');
  return `${name.slice(0, 1)}•••@${domain ?? ''}`;
}

/**
 * The second step of signing in: after a correct password, a person who has
 * the `auth:two_step` permission is emailed a six-digit code and must type it
 * in. The code is kept only as a hash, in Redis, for ten minutes.
 */
@Injectable()
export class TwoStepService {
  constructor(
    private readonly redis: RedisService,
    private readonly mail: MailService,
    private readonly rbac: RbacService,
  ) {}

  /**
   * The Super Admin is left out on purpose: that account holds every
   * permission automatically, and a failing email service must not lock the
   * only person who can fix things out. Without an email service nobody can
   * be sent a code, so the step is skipped.
   */
  async required(
    userId: string,
    organizationId: string,
    roles: string[],
  ): Promise<boolean> {
    if (roles.includes('SUPER_ADMIN') || !this.mail.isConfigured()) {
      return false;
    }
    const permissions = await this.rbac.getEffectivePermissions(
      userId,
      organizationId,
    );
    return permissions.includes(TWO_STEP_PERMISSION);
  }

  async start(person: {
    userId: string;
    organizationId: string;
    email: string;
    firstName: string;
  }): Promise<TwoStepPrompt> {
    const challengeId = newId();
    const now = Date.now();
    const challenge: Challenge = {
      ...person,
      codeHash: '',
      attempts: 0,
      resends: 0,
      sentAt: now,
      expiresAt: now + CODE_TTL_SECONDS * 1000,
    };
    await this.sendCode(challengeId, challenge);
    return this.prompt(challengeId, challenge);
  }

  /** A fresh code for the same sign-in; the old one stops working. */
  async resend(challengeId: string): Promise<TwoStepPrompt> {
    const challenge = await this.load(challengeId);
    if (!challenge) throw this.expired();
    const waited = (Date.now() - challenge.sentAt) / 1000;
    if (challenge.resends >= MAX_RESENDS || waited < RESEND_AFTER_SECONDS) {
      throw new HttpException(
        {
          code: 'TWO_STEP_RESEND_TOO_SOON',
          message:
            challenge.resends >= MAX_RESENDS
              ? 'No more codes can be sent for this sign-in. Start again with your password.'
              : 'Please wait a little before asking for another code',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const now = Date.now();
    const next: Challenge = {
      ...challenge,
      attempts: 0,
      resends: challenge.resends + 1,
      sentAt: now,
      expiresAt: now + CODE_TTL_SECONDS * 1000,
    };
    await this.sendCode(challengeId, next);
    return this.prompt(challengeId, next);
  }

  /** A right code works once. Too many wrong ones end the sign-in. */
  async verify(challengeId: string, code: string): Promise<TwoStepOutcome> {
    const challenge = await this.load(challengeId);
    if (!challenge) return { ok: false, reason: 'expired' };
    const who = {
      userId: challenge.userId,
      organizationId: challenge.organizationId,
    };

    const given = Buffer.from(this.hash(challengeId, code), 'hex');
    const expected = Buffer.from(challenge.codeHash, 'hex');
    if (given.length === expected.length && timingSafeEqual(given, expected)) {
      await this.redis.del(this.key(challengeId));
      return { ok: true, ...who };
    }

    const attempts = challenge.attempts + 1;
    if (attempts >= MAX_ATTEMPTS) {
      await this.redis.del(this.key(challengeId));
      return { ok: false, reason: 'too_many_attempts', ...who };
    }
    await this.save(challengeId, { ...challenge, attempts });
    return { ok: false, reason: 'wrong_code', ...who };
  }

  expired(): UnauthorizedException {
    return new UnauthorizedException({
      code: 'TWO_STEP_EXPIRED',
      message: 'That code is no longer valid. Sign in again to get a new one.',
    });
  }

  private async sendCode(challengeId: string, challenge: Challenge) {
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.save(challengeId, {
      ...challenge,
      codeHash: this.hash(challengeId, code),
    });
    try {
      await this.mail.send({
        to: challenge.email,
        subject: `${code} is your sign-in code`,
        heading: 'Your sign-in code',
        code,
        body: [
          `Hello ${challenge.firstName},`,
          '',
          'Enter this code to finish signing in:',
          '',
          code,
          '',
          `It works once and is valid for ${CODE_TTL_SECONDS / 60} minutes.`,
          'If you did not just try to sign in, someone else knows your password: change it and tell your administrator.',
        ].join('\n'),
      });
    } catch {
      await this.redis.del(this.key(challengeId));
      throw new ServiceUnavailableException({
        code: 'TWO_STEP_SEND_FAILED',
        message:
          'We could not email your sign-in code. Please try again in a moment.',
      });
    }
  }

  private prompt(challengeId: string, challenge: Challenge): TwoStepPrompt {
    return {
      challengeId,
      sentTo: maskEmail(challenge.email),
      expiresInSeconds: CODE_TTL_SECONDS,
    };
  }

  private async load(challengeId: string): Promise<Challenge | null> {
    const raw = await this.redis.get(this.key(challengeId));
    if (!raw) return null;
    try {
      const challenge = JSON.parse(raw) as Challenge;
      return challenge.expiresAt > Date.now() ? challenge : null;
    } catch {
      return null;
    }
  }

  private async save(challengeId: string, challenge: Challenge) {
    const seconds = Math.max(
      1,
      Math.ceil((challenge.expiresAt - Date.now()) / 1000),
    );
    await this.redis.set(
      this.key(challengeId),
      JSON.stringify(challenge),
      seconds,
    );
  }

  private hash(challengeId: string, code: string): string {
    return sha256(`${challengeId}:${code}`);
  }

  private key(challengeId: string): string {
    return `auth:two-step:${challengeId}`;
  }
}
