import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MailService } from '@/modules/mail/mail.service';
import { PrismaService } from '@/prisma/prisma.service';
import { RedisService } from '@/redis/redis.service';

/** Different people who must be turned away from one address before the admin is told. */
export const REFUSALS_BEFORE_ALERT = 3;
/** People are counted together when they were turned away within this time. */
const WINDOW_SECONDS = 60 * 60;
/** One email per address in this time, however many more people arrive. */
const ALERT_EVERY_SECONDS = 6 * 60 * 60;

export interface RefusedAddress {
  address: string;
  /** Different people turned away from it in the last hour. */
  people: number;
}

/**
 * Notices when the office's internet address has changed. An office shares
 * one address, so when several people without the permission to check in
 * from anywhere are turned away from the same new address, that address is
 * very likely the office. The Super Admin is emailed and allows it with one
 * click; nothing changes without them.
 */
@Injectable()
export class OfficeAddressService {
  private readonly logger = new Logger(OfficeAddressService.name);
  private readonly frontendUrl: string;

  constructor(
    private readonly redis: RedisService,
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    config: ConfigService,
  ) {
    this.frontendUrl = (
      config.get<string>('app.frontendUrl') ?? 'http://localhost:3001'
    ).replace(/\/+$/, '');
  }

  /** Notes that this person was turned away from this address. Never fails the request. */
  async refused(
    organizationId: string,
    userId: string,
    address: string,
  ): Promise<void> {
    if (!address) return;
    try {
      const client = this.redis.getClient();
      const key = this.key(organizationId, address);
      await client.sadd(key, userId);
      await client.expire(key, WINDOW_SECONDS);
      await client.sadd(this.index(organizationId), address);
      await client.expire(this.index(organizationId), WINDOW_SECONDS);
      const people = await client.scard(key);
      if (people < REFUSALS_BEFORE_ALERT) return;
      const first = await client.set(
        `${key}:alerted`,
        '1',
        'EX',
        ALERT_EVERY_SECONDS,
        'NX',
      );
      if (first) await this.alert(organizationId, address, people);
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown error';
      this.logger.warn(`A refused check-in could not be noted: ${reason}`);
    }
  }

  /** Addresses enough people were turned away from lately, most people first. */
  async pending(organizationId: string): Promise<RefusedAddress[]> {
    const client = this.redis.getClient();
    const addresses = await client.smembers(this.index(organizationId));
    const rows: RefusedAddress[] = [];
    for (const address of addresses) {
      const people = await client.scard(this.key(organizationId, address));
      if (people >= REFUSALS_BEFORE_ALERT) rows.push({ address, people });
    }
    return rows.sort((a, b) => b.people - a.people);
  }

  /** The address was allowed (or dismissed): stop counting it. */
  async clear(organizationId: string, address: string): Promise<void> {
    const client = this.redis.getClient();
    const key = this.key(organizationId, address);
    await client.del(key, `${key}:alerted`);
    await client.srem(this.index(organizationId), address);
  }

  private async alert(organizationId: string, address: string, people: number) {
    if (!this.mail.isConfigured()) return;
    const admins = await this.prisma.user.findMany({
      where: {
        deletedAt: null,
        status: 'ACTIVE',
        memberships: { some: { organizationId } },
        roles: { some: { role: { name: 'SUPER_ADMIN' } } },
      },
      select: { email: true, firstName: true },
    });
    const url = `${this.frontendUrl}/attendance?tab=settings&allow=${encodeURIComponent(address)}`;
    for (const admin of admins) {
      try {
        await this.mail.send({
          to: admin.email,
          subject: `${people} people could not check in from ${address}`,
          heading: 'Has the office address changed?',
          action: { label: 'Review and allow', url },
          body: [
            `Hello ${admin.firstName},`,
            '',
            `${people} different people tried to check in from the internet address ${address} in the last hour and were turned away, because it is not one of the office addresses.`,
            '',
            'When several people share one new address, the office connection has usually been given a new address. If that is what happened, allow it and they can check in straight away:',
            '',
            url,
            '',
            'If these people are not at the office, do nothing: they stay unable to check in from there.',
          ].join('\n'),
        });
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'unknown error';
        this.logger.warn(`The office-address email was not sent: ${reason}`);
      }
    }
  }

  private key(organizationId: string, address: string): string {
    return `attendance:refused:${organizationId}:${address}`;
  }

  private index(organizationId: string): string {
    return `attendance:refused:index:${organizationId}`;
  }
}
