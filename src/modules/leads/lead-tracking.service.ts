import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PlatformService } from '@/modules/platform/platform.service';
import { phoneHash } from './lead-teams';
import { LeadTeamsService } from './lead-teams.service';
import { ReferralsService } from './referrals.service';
import { PrismaService } from '@/prisma/prisma.service';
import { RedisService } from '@/redis/redis.service';
import {
  PlatformDeposit,
  findPlayer,
  PlatformMovement,
  readTransactions,
  toPlatformPhone,
} from './platform-records';

/** How often the platform is checked. */
const RUN_EVERY_MS = 5 * 60 * 1000;
/** Numbers looked up per run, and how many lookups go out at once. */
const LOOKUPS_PER_RUN = 300;
const LOOKUPS_AT_ONCE = 5;
/** A called number that has not registered yet is looked up again this often. */
const RECHECK_AFTER_MS = 3 * 60 * 60 * 1000;
/** Transactions per page (the platform's maximum) and pages read per run. */
const TRANSACTIONS_PER_PAGE = 100;
const MAX_TRANSACTION_PAGES = 150;
/**
 * Each run reads this far back past where the last one stopped, because a
 * deposit starts as "pending" and only becomes "success" a little later.
 */
const TRANSACTION_OVERLAP_MS = 2 * 60 * 60 * 1000;

/**
 * Reading the past for a newly saved sign-up link: pages per run, and how
 * many pages to step back each time because new transactions push older ones
 * down the list between runs.
 */
const HISTORY_PAGES_PER_RUN = 100;
const HISTORY_OVERLAP_PAGES = 3;

const LOCK_KEY = 'leads:tracking:lock';
/** Where the reading of the past has got to: `{ links, page }`. */
const HISTORY_KEY = 'leads:tracking:history';
/** Set once every transaction ever made has been read for last-deposit dates. */
const DEPOSIT_HISTORY_DONE_KEY = 'leads:tracking:deposit-history-done';
const CURSOR_KEY = 'leads:tracking:transactions-cursor';
const LAST_RUN_KEY = 'leads:tracking:last-run';
/** Set once the amounts of deposits found before amounts were kept have been looked for. */
const AMOUNTS_BACKFILLED_KEY = 'leads:tracking:amounts-backfilled';

export interface TrackingResult {
  configured: boolean;
  /** False when another run was already going, so this one did nothing. */
  ran: boolean;
  lookedUp: number;
  registered: number;
  alreadyRegistered: number;
  deposited: number;
}

type TrackedLead = Prisma.LeadGetPayload<{
  select: { id: true; phone: true; trackingUntil: true; creditedToId: true };
}>;

/**
 * Watches called numbers on the ChezaScore platform.
 *
 * Registration: each number is looked up by phone. A player who existed
 * before the first call is marked "already registered" and counts for nobody;
 * one who signed up after a call, inside the 30-day window, counts for the
 * telemarketer who made the last call before the sign-up.
 *
 * Deposits: the platform cannot be asked about one number, so the newest
 * transactions are read and matched against the numbers being watched.
 *
 * Runs every few minutes in whichever process loads it. A Redis lock keeps
 * two processes from running it at once.
 */
@Injectable()
export class LeadTrackingService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LeadTrackingService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly platform: PlatformService,
    private readonly referrals: ReferralsService,
    private readonly teams: LeadTeamsService,
  ) {}

  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') return;
    // The first run waits a little so start-up is not slowed down.
    this.timer = setTimeout(() => void this.loop(), 20_000);
  }

  onModuleDestroy(): void {
    if (this.timer) clearTimeout(this.timer);
  }

  private async loop(): Promise<void> {
    try {
      await this.run();
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown error';
      this.logger.warn(`Lead tracking run failed: ${reason}`);
    } finally {
      this.timer = setTimeout(() => void this.loop(), RUN_EVERY_MS);
    }
  }

  async status() {
    return {
      configured: this.platform.isConfigured(),
      lastRunAt: await this.redis.get(LAST_RUN_KEY),
    };
  }

  /**
   * Asks the platform about one number straight away, so a call report shows
   * at once whether the person is a player. Never throws: if the platform
   * cannot be reached, the regular check picks the number up later.
   */
  async checkLead(
    leadId: string,
  ): Promise<'none' | 'registered' | 'already' | 'skipped'> {
    if (!this.platform.isConfigured()) return 'skipped';
    try {
      const lead = await this.prisma.lead.findFirst({
        where: { id: leadId, deletedAt: null, registeredAt: null },
        select: {
          id: true,
          phone: true,
          trackingUntil: true,
          creditedToId: true,
        },
      });
      if (!lead) return 'skipped';
      return await this.checkRegistration(lead);
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown error';
      this.logger.warn(`Could not check a number after its call: ${reason}`);
      return 'skipped';
    }
  }

  /** One full check. Safe to call by hand; a run already in progress wins. */
  async run(): Promise<TrackingResult> {
    const result: TrackingResult = {
      configured: this.platform.isConfigured(),
      ran: false,
      lookedUp: 0,
      registered: 0,
      alreadyRegistered: 0,
      deposited: 0,
    };
    if (!result.configured) return result;

    const locked = await this.redis
      .getClient()
      .set(LOCK_KEY, '1', 'EX', 600, 'NX');
    if (!locked) return result;

    try {
      result.ran = true;
      // A telemarketer's own sign-up link comes first: whoever registered
      // through it is theirs. Looking numbers up one by one is the fallback
      // for everyone else.
      await this.prepareTeams();
      await this.referrals.syncSignups();
      const links = await this.creditFromLinks();
      result.registered += links.credited;
      await this.checkRegistrations(result);
      await this.checkDeposits(result, links.since);
      await this.readHistory(result);
      // With the facts up to date, every number goes to the team it belongs to.
      await this.sortIntoTeams();
      await this.redis.set(LAST_RUN_KEY, new Date().toISOString());
      if (result.registered || result.alreadyRegistered || result.deposited) {
        this.logger.log(
          `Tracking: ${result.registered} registered, ${result.alreadyRegistered} already registered, ${result.deposited} deposited`,
        );
      }
      return result;
    } finally {
      await this.redis.del(LOCK_KEY);
    }
  }

  /** Looks up numbers never checked, then called numbers still being watched. */
  private async checkRegistrations(result: TrackingResult): Promise<void> {
    const now = new Date();
    const leads = await this.prisma.lead.findMany({
      where: {
        deletedAt: null,
        registeredAt: null,
        OR: [
          { platformCheckedAt: null },
          {
            trackingUntil: { gt: now },
            platformCheckedAt: {
              lt: new Date(now.getTime() - RECHECK_AFTER_MS),
            },
          },
        ],
      },
      select: {
        id: true,
        phone: true,
        trackingUntil: true,
        creditedToId: true,
      },
      orderBy: { platformCheckedAt: { sort: 'asc', nulls: 'first' } },
      take: LOOKUPS_PER_RUN,
    });

    for (let index = 0; index < leads.length; index += LOOKUPS_AT_ONCE) {
      const outcomes = await Promise.all(
        leads
          .slice(index, index + LOOKUPS_AT_ONCE)
          .map((lead) => this.checkRegistration(lead)),
      );
      for (const outcome of outcomes) {
        result.lookedUp++;
        if (outcome === 'registered') result.registered++;
        if (outcome === 'already') result.alreadyRegistered++;
      }
    }
  }

  /** Looks one number up and records what was found. */
  private async checkRegistration(
    lead: TrackedLead,
  ): Promise<'none' | 'registered' | 'already'> {
    const reply = await this.platform.findUserByPhone(
      toPlatformPhone(lead.phone),
    );
    const player = findPlayer(reply, lead.phone);
    const checkedAt = new Date();

    if (!player) {
      await this.prisma.lead.update({
        where: { id: lead.id },
        data: { platformCheckedAt: checkedAt },
      });
      return 'none';
    }

    const firstCall = await this.prisma.leadCall.findFirst({
      where: { leadId: lead.id },
      orderBy: { calledAt: 'asc' },
      select: { calledAt: true },
    });
    const inWindow =
      firstCall !== null &&
      player.registeredAt >= firstCall.calledAt &&
      lead.trackingUntil !== null &&
      player.registeredAt <= lead.trackingUntil;

    if (!inWindow) {
      // A player from before the call (or with no call at all) is nobody's
      // conversion, so there is nothing further to watch for. One nobody has
      // rung yet is also taken off the telemarketer's list: there is no point
      // calling someone who already plays.
      await this.prisma.lead.update({
        where: { id: lead.id },
        data: {
          registeredAt: player.registeredAt,
          alreadyRegistered: true,
          trackingUntil: null,
          platformCheckedAt: checkedAt,
          ...(firstCall === null
            ? { assignedToId: null, assignedAt: null }
            : {}),
        },
      });
      return 'already';
    }

    await this.prisma.lead.update({
      where: { id: lead.id },
      data: {
        registeredAt: player.registeredAt,
        alreadyRegistered: false,
        creditedToId: await this.callerBefore(lead.id, player.registeredAt),
        platformCheckedAt: checkedAt,
      },
    });
    return 'registered';
  }

  /** Reads the newest transactions and marks watched numbers that deposited. */
  private async checkDeposits(
    result: TrackingResult,
    linkedSince: Date | null = null,
  ): Promise<void> {
    const cursor = await this.redis.get(CURSOR_KEY);
    let stopAt: Date;
    if (cursor) {
      stopAt = new Date(new Date(cursor).getTime() - TRANSACTION_OVERLAP_MS);
    } else {
      // First run: go back to the oldest call still inside its window.
      const oldest = await this.prisma.leadCall.findFirst({
        where: { lead: { deletedAt: null, trackingUntil: { gt: new Date() } } },
        orderBy: { calledAt: 'asc' },
        select: { calledAt: true },
      });
      stopAt = oldest?.calledAt ?? new Date();
    }

    // Players just found through a sign-up link may have paid in before this
    // run's usual reach: read back to the earliest of their sign-ups.
    if (linkedSince && linkedSince < stopAt) stopAt = linkedSince;

    // Once: numbers marked as deposited before amounts were kept have no
    // amount yet, so read back as far as the earliest of them (as far as one
    // run reaches).
    if (!(await this.redis.get(AMOUNTS_BACKFILLED_KEY))) {
      const earliest = await this.prisma.lead.findFirst({
        where: {
          deletedAt: null,
          depositedAt: { not: null },
          deposits: { none: {} },
        },
        orderBy: { depositedAt: 'asc' },
        select: { depositedAt: true },
      });
      if (earliest?.depositedAt && earliest.depositedAt < stopAt) {
        stopAt = earliest.depositedAt;
      }
      await this.redis.set(AMOUNTS_BACKFILLED_KEY, new Date().toISOString());
    }

    const deposits: PlatformDeposit[] = [];
    const movements: PlatformMovement[] = [];
    let newest: Date | undefined;
    let page = 1;
    for (; page <= MAX_TRANSACTION_PAGES; page++) {
      const batch = readTransactions(
        await this.platform.listTransactions(page, TRANSACTIONS_PER_PAGE),
      );
      if (batch.times.length === 0) break;
      for (const time of batch.times) {
        if (!newest || time > newest) newest = time;
      }
      deposits.push(
        ...batch.deposits.filter((deposit) => deposit.at >= stopAt),
      );
      movements.push(
        ...batch.movements.filter((movement) => movement.at >= stopAt),
      );
      // Newest first: once a whole page is older than the stop point, so is the rest.
      if (batch.times.every((time) => time < stopAt)) break;
    }
    if (page > MAX_TRANSACTION_PAGES) {
      this.logger.warn(
        'Transaction history is longer than one run reads; older deposits were not checked',
      );
    }

    result.deposited += await this.applyDeposits(deposits);
    await this.recordDepositAmounts(deposits);
    await this.recordPlayerDeposits(deposits);
    await this.teams.creditDeposits(deposits);
    await this.referrals.recordTransactions(movements);
    if (newest) await this.redis.set(CURSOR_KEY, newest.toISOString());
  }

  /**
   * Reading the past. Two things need transactions older than the usual
   * couple of hours:
   * - when each player last deposited, which decides who is Active and who
   *   has gone quiet (Retention). That needs the whole history, once;
   * - a sign-up link saved today, whose players paid in long before.
   * Each run reads a stretch further back until the work is done.
   */
  private async readHistory(result: TrackingResult): Promise<void> {
    try {
      const everything = !(await this.redis.get(DEPOSIT_HISTORY_DONE_KEY));
      const pending = await this.referrals.pendingHistory();
      if (!everything && !pending.linkIds.length) return;
      if (!everything && !pending.since) {
        // Nobody has signed up through those links: there is no past to read.
        await this.referrals.markHistoryRead(pending.linkIds);
        return;
      }

      // The whole history serves the links too. A link added part-way
      // through a links-only reading starts that reading again from the top.
      const key = everything
        ? 'everything'
        : [...pending.linkIds].sort().join(',');
      const saved = JSON.parse(
        (await this.redis.get(HISTORY_KEY)) ?? 'null',
      ) as { links: string; page: number; linkIds?: string[] } | null;
      const resumed = saved?.links === key;
      let page = resumed ? Math.max(1, saved.page - HISTORY_OVERLAP_PAGES) : 1;
      // Only links known when the reading began have had every page read.
      const linkIds = resumed ? (saved.linkIds ?? []) : pending.linkIds;
      const since = everything ? new Date(0) : (pending.since as Date);

      const deposits: PlatformDeposit[] = [];
      const movements: PlatformMovement[] = [];
      let done = false;
      for (let read = 0; read < HISTORY_PAGES_PER_RUN && !done; read++) {
        const batch = readTransactions(
          await this.platform.listTransactions(page, TRANSACTIONS_PER_PAGE),
        );
        deposits.push(...batch.deposits.filter((item) => item.at >= since));
        movements.push(...batch.movements.filter((item) => item.at >= since));
        // Newest first: the end of the list, or a page wholly before the
        // point of interest, means there is nothing older to find.
        done =
          batch.times.length === 0 || batch.times.every((time) => time < since);
        if (!done) page++;
      }

      result.deposited += await this.applyDeposits(deposits);
      await this.recordDepositAmounts(deposits);
      await this.recordPlayerDeposits(deposits);
      await this.teams.creditDeposits(deposits);
      await this.referrals.recordTransactions(movements);
      if (done) {
        await this.referrals.markHistoryRead(linkIds);
        await this.redis.del(HISTORY_KEY);
        if (everything) {
          await this.redis.set(
            DEPOSIT_HISTORY_DONE_KEY,
            new Date().toISOString(),
          );
        }
        this.logger.log(
          everything
            ? 'The whole transaction history is read: last deposits are known'
            : 'Older transactions of sign-up links are all read',
        );
      } else {
        await this.redis.set(
          HISTORY_KEY,
          JSON.stringify({ links: key, page, linkIds }),
        );
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown error';
      this.logger.warn(`Older transactions could not be read: ${reason}`);
    }
  }

  /**
   * Remembers when each player last deposited, by a hash of the phone number.
   * It is what tells an Active player from one who has gone quiet.
   */
  private async recordPlayerDeposits(deposits: PlatformDeposit[]) {
    const latest = new Map<string, Date>();
    for (const deposit of deposits) {
      const hash = phoneHash(deposit.phone);
      const known = latest.get(hash);
      if (!known || deposit.at > known) latest.set(hash, deposit.at);
    }
    const rows = [...latest.entries()];
    for (let start = 0; start < rows.length; start += 1000) {
      const batch = rows.slice(start, start + 1000);
      const hashes = batch.map(([hash]) => hash);
      // UTC, in the form a timestamp without time zone is written.
      const times = batch.map(([, at]) =>
        at.toISOString().replace('T', ' ').replace('Z', ''),
      );
      await this.prisma.$executeRaw`
        INSERT INTO player_deposits (phone_hash, last_deposit_at, updated_at)
        SELECT hash, at::timestamp, now()
        FROM unnest(${hashes}::text[], ${times}::text[]) AS row(hash, at)
        ON CONFLICT (phone_hash) DO UPDATE
        SET last_deposit_at = GREATEST(player_deposits.last_deposit_at, EXCLUDED.last_deposit_at),
            updated_at = now()`;
    }
  }

  /** Never stops the run: a failure here is tried again next time. */
  private async sortIntoTeams(): Promise<void> {
    try {
      await this.teams.sync();
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown error';
      this.logger.warn(`Numbers could not be sorted into teams: ${reason}`);
    }
  }

  /** Whose each player is must be known before deposits are read. */
  private async prepareTeams(): Promise<void> {
    try {
      await this.teams.prepare();
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown error';
      this.logger.warn(`Teams could not be brought up to date: ${reason}`);
    }
  }

  /** Never stops the run: the number-by-number check still follows. */
  private async creditFromLinks(): Promise<{
    credited: number;
    since: Date | null;
  }> {
    try {
      return await this.referrals.creditLeads();
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown error';
      this.logger.warn(
        `Sign-up links could not be matched to numbers: ${reason}`,
      );
      return { credited: 0, since: null };
    }
  }

  /**
   * Keeps the amount of every deposit a credited player made from their first
   * counted deposit until the end of the watching window.
   */
  private async recordDepositAmounts(
    deposits: PlatformDeposit[],
  ): Promise<number> {
    const priced = deposits.filter((deposit) => deposit.id && deposit.amount);
    if (priced.length === 0) return 0;
    const leads =
      (await this.prisma.lead.findMany({
        where: {
          phone: { in: [...new Set(priced.map((deposit) => deposit.phone))] },
          deletedAt: null,
          alreadyRegistered: false,
          depositedAt: { not: null },
          trackingUntil: { not: null },
        },
        select: {
          id: true,
          organizationId: true,
          phone: true,
          depositedAt: true,
          trackingUntil: true,
        },
      })) ?? [];

    const data = leads.flatMap((lead) =>
      priced
        .filter(
          (deposit) =>
            deposit.phone === lead.phone &&
            deposit.at >= lead.depositedAt! &&
            deposit.at <= lead.trackingUntil!,
        )
        .map((deposit) => ({
          organizationId: lead.organizationId,
          leadId: lead.id,
          platformTransactionId: deposit.id!,
          amount: deposit.amount!,
          occurredAt: deposit.at,
        })),
    );
    if (data.length === 0) return 0;
    const created = await this.prisma.leadDeposit.createMany({
      data,
      skipDuplicates: true,
    });
    return created.count;
  }

  private async applyDeposits(deposits: PlatformDeposit[]): Promise<number> {
    if (deposits.length === 0) return 0;
    // A number's earliest deposit is the one that counts.
    const earliest = new Map<string, Date>();
    for (const deposit of [...deposits].sort(
      (a, b) => a.at.getTime() - b.at.getTime(),
    )) {
      if (!earliest.has(deposit.phone)) earliest.set(deposit.phone, deposit.at);
    }

    const leads = await this.prisma.lead.findMany({
      where: {
        phone: { in: [...earliest.keys()] },
        deletedAt: null,
        depositedAt: null,
        alreadyRegistered: false,
        trackingUntil: { not: null },
      },
      select: {
        id: true,
        phone: true,
        trackingUntil: true,
        creditedToId: true,
        registeredAt: true,
      },
    });

    let marked = 0;
    for (const lead of leads) {
      // Someone who deposited has an account. Find out when it was opened
      // first: a player from before the call does not count.
      if (!lead.registeredAt) {
        const outcome = await this.checkRegistration(lead);
        if (outcome !== 'registered') continue;
      }
      // Any deposit inside the window counts, not only the earliest overall.
      const firstCall = await this.prisma.leadCall.findFirst({
        where: { leadId: lead.id },
        orderBy: { calledAt: 'asc' },
        select: { calledAt: true },
      });
      // Through a link, anything after the registration counts; otherwise
      // only what follows the first call.
      const current = await this.prisma.lead.findUnique({
        where: { id: lead.id },
        select: { creditedToId: true, viaReferral: true, registeredAt: true },
      });
      const from = current?.viaReferral
        ? current.registeredAt
        : (firstCall?.calledAt ?? null);
      const qualifying = deposits
        .filter(
          (deposit) =>
            deposit.phone === lead.phone &&
            from !== null &&
            deposit.at >= from &&
            deposit.at <= lead.trackingUntil!,
        )
        .sort((a, b) => a.at.getTime() - b.at.getTime())[0];
      if (!qualifying) continue;

      await this.prisma.lead.update({
        where: { id: lead.id },
        data: {
          depositedAt: qualifying.at,
          creditedToId:
            current?.creditedToId ??
            (await this.callerBefore(lead.id, qualifying.at)),
        },
      });
      marked++;
    }
    return marked;
  }

  /** The telemarketer who made the last call at or before this moment. */
  private async callerBefore(
    leadId: string,
    moment: Date,
  ): Promise<string | null> {
    const call = await this.prisma.leadCall.findFirst({
      where: { leadId, calledAt: { lte: moment } },
      orderBy: { calledAt: 'desc' },
      select: { userId: true },
    });
    return call?.userId ?? null;
  }
}
