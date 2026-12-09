import { LeadTrackingService } from './lead-tracking.service';
import {
  findPlayer,
  readTransactions,
  toPlatformPhone,
} from './platform-records';

const CALLED = new Date('2026-12-01T10:00:00Z');
const WINDOW_END = new Date('2026-12-31T10:00:00Z');

function createService(options: {
  leads?: unknown[];
  depositLeads?: unknown[];
  /** Numbers already marked as deposited, for keeping amounts. */
  pricedLeads?: unknown[];
  /** Numbers the sign-up links marked as registered in this run. */
  linkCredits?: number;
  /** Earliest sign-up among them. */
  linkedSince?: Date;
  /** Leave the whole transaction history still to be read. */
  wholeHistory?: boolean;
  users?: unknown[];
  transactions?: unknown[];
  firstCall?: { calledAt: Date } | null;
}) {
  const store = new Map<string, string>();
  // The once-only reading of the whole history is done, unless a test wants it.
  if (!options.wholeHistory) {
    store.set('leads:tracking:deposit-history-done', '2026-12-01T00:00:00Z');
  }
  const prisma = {
    lead: {
      findMany: jest
        .fn()
        .mockResolvedValueOnce(options.leads ?? [])
        .mockResolvedValueOnce(options.depositLeads ?? [])
        .mockResolvedValue(options.pricedLeads ?? []),
      findFirst: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
      findUnique: jest.fn().mockResolvedValue({ creditedToId: null }),
    },
    $executeRaw: jest.fn().mockResolvedValue(0),
    leadDeposit: {
      createMany: jest.fn(async ({ data }: { data: unknown[] }) => ({
        count: data.length,
      })),
    },
    leadCall: {
      findFirst: jest.fn(async (args: { orderBy: { calledAt: string } }) =>
        args.orderBy.calledAt === 'asc'
          ? options.firstCall === undefined
            ? { calledAt: CALLED }
            : options.firstCall
          : { userId: 'user-tm' },
      ),
    },
  };
  const redis = {
    get: jest.fn(async (key: string) => store.get(key) ?? null),
    set: jest.fn(
      async (key: string, value: string) => void store.set(key, value),
    ),
    del: jest.fn(async (key: string) => void store.delete(key)),
    getClient: () => ({ set: jest.fn().mockResolvedValue('OK') }),
  };
  const platform = {
    isConfigured: jest.fn().mockReturnValue(true),
    findUserByPhone: jest
      .fn()
      .mockResolvedValue({ users: options.users ?? [] }),
    listTransactions: jest
      .fn()
      .mockResolvedValueOnce({ transactions: options.transactions ?? [] })
      .mockResolvedValue({ transactions: [] }),
  };
  const referrals = {
    syncSignups: jest.fn().mockResolvedValue(0),
    recordTransactions: jest.fn().mockResolvedValue(0),
    pendingHistory: jest.fn().mockResolvedValue({ linkIds: [], since: null }),
    markHistoryRead: jest.fn().mockResolvedValue(undefined),
    creditLeads: jest.fn().mockResolvedValue({
      credited: options.linkCredits ?? 0,
      since: options.linkedSince ?? null,
    }),
  };
  const teams = {
    sync: jest.fn().mockResolvedValue({ moved: 0, returned: 0 }),
    prepare: jest.fn().mockResolvedValue(undefined),
    creditDeposits: jest.fn().mockResolvedValue(0),
  };
  const service = new LeadTrackingService(
    prisma as never,
    redis as never,
    platform as never,
    referrals as never,
    teams as never,
  );
  return { service, prisma, platform, store, referrals, teams };
}

const lead = {
  id: 'lead-1',
  phone: '254712345678',
  trackingUntil: WINDOW_END,
  creditedToId: null,
};

describe('LeadTrackingService', () => {
  it('does nothing when the platform is not set up', async () => {
    const { service, platform, prisma } = createService({});
    platform.isConfigured.mockReturnValue(false);

    const result = await service.run();

    expect(result).toMatchObject({ configured: false, ran: false });
    expect(prisma.lead.findMany).not.toHaveBeenCalled();
  });

  it('only notes the check when the number has no account yet', async () => {
    const { service, prisma, platform } = createService({ leads: [lead] });

    const result = await service.run();

    expect(platform.findUserByPhone).toHaveBeenCalledWith('0712345678');
    expect(result).toMatchObject({
      lookedUp: 1,
      registered: 0,
      alreadyRegistered: 0,
    });
    expect(prisma.lead.update.mock.calls[0][0].data).toEqual({
      platformCheckedAt: expect.any(Date),
    });
  });

  it('credits the caller when the person signed up after the call', async () => {
    const { service, prisma } = createService({
      leads: [lead],
      users: [{ phone: '0712345678', createdAt: '2026-12-03T08:00:00Z' }],
    });

    const result = await service.run();

    expect(result.registered).toBe(1);
    expect(prisma.lead.update.mock.calls[0][0].data).toMatchObject({
      registeredAt: new Date('2026-12-03T08:00:00Z'),
      alreadyRegistered: false,
      creditedToId: 'user-tm',
    });
  });

  it('marks a player from before the call as already registered, with no credit', async () => {
    const { service, prisma } = createService({
      leads: [lead],
      users: [{ phone: '0712345678', createdAt: '2026-06-01T08:00:00Z' }],
    });

    const result = await service.run();

    expect(result).toMatchObject({ registered: 0, alreadyRegistered: 1 });
    const data = prisma.lead.update.mock.calls[0][0].data;
    expect(data).toMatchObject({
      alreadyRegistered: true,
      trackingUntil: null,
    });
    expect(data).not.toHaveProperty('creditedToId');
  });

  it('marks an uploaded number that nobody has called yet as already registered', async () => {
    const { service } = createService({
      leads: [{ ...lead, trackingUntil: null }],
      users: [{ phone: '0712345678', createdAt: '2026-12-03T08:00:00Z' }],
      firstCall: null,
    });

    expect((await service.run()).alreadyRegistered).toBe(1);
  });

  it('marks a deposit made inside the window and remembers where it stopped', async () => {
    const { service, prisma, store } = createService({
      depositLeads: [
        { ...lead, registeredAt: new Date('2026-12-03T08:00:00Z') },
      ],
      transactions: [
        {
          phone: '0712345678',
          type: 'deposit',
          status: 'success',
          createdAt: '2026-12-04T09:00:00Z',
        },
        {
          phone: '0712345678',
          type: 'deposit',
          status: 'pending',
          createdAt: '2026-12-03T09:00:00Z',
        },
        {
          phone: '0799000111',
          type: 'withdrawal',
          status: 'success',
          createdAt: '2026-12-02T09:00:00Z',
        },
      ],
    });

    const result = await service.run();

    expect(result.deposited).toBe(1);
    expect(prisma.lead.update.mock.calls[0][0].data).toEqual({
      depositedAt: new Date('2026-12-04T09:00:00Z'),
      creditedToId: 'user-tm',
    });
    expect(store.get('leads:tracking:transactions-cursor')).toBe(
      '2026-12-04T09:00:00.000Z',
    );
  });

  it('keeps the amount of each deposit inside the window, once per transaction', async () => {
    const { service, prisma } = createService({
      pricedLeads: [
        {
          id: 'lead-1',
          organizationId: 'org-1',
          phone: '254712345678',
          depositedAt: new Date('2026-12-04T09:00:00Z'),
          trackingUntil: new Date('2026-12-30T00:00:00Z'),
        },
      ],
      transactions: [
        {
          _id: 't2',
          phone: '0712345678',
          type: 'deposit',
          status: 'success',
          amount: '250',
          createdAt: '2026-12-05T09:00:00Z',
        },
        {
          _id: 't1',
          phone: '0712345678',
          type: 'deposit',
          status: 'success',
          amount: '500.5',
          createdAt: '2026-12-04T09:00:00Z',
        },
        // Before the first counted deposit, so before the call.
        {
          _id: 't0',
          phone: '0712345678',
          type: 'deposit',
          status: 'success',
          amount: '900',
          createdAt: '2026-12-03T23:00:00Z',
        },
        // Someone nobody called.
        {
          _id: 't9',
          phone: '0799000111',
          type: 'deposit',
          status: 'success',
          amount: '70',
          createdAt: '2026-12-05T10:00:00Z',
        },
      ],
    });

    await service.run();

    expect(prisma.leadDeposit.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          leadId: 'lead-1',
          platformTransactionId: 't2',
          amount: '250.00',
        }),
        expect.objectContaining({
          leadId: 'lead-1',
          platformTransactionId: 't1',
          amount: '500.50',
        }),
      ],
      skipDuplicates: true,
    });
  });

  it('checks one number straight after its call report, and never throws', async () => {
    const { service, prisma, platform } = createService({
      users: [{ phone: '0712345678', createdAt: '2026-01-05T08:00:00Z' }],
    });
    prisma.lead.findFirst.mockResolvedValue(lead);

    // A player from long before the call.
    expect(await service.checkLead('lead-1')).toBe('already');
    expect(prisma.lead.update.mock.calls[0][0].data).toMatchObject({
      alreadyRegistered: true,
      trackingUntil: null,
    });

    platform.findUserByPhone.mockRejectedValue(new Error('platform down'));
    expect(await service.checkLead('lead-1')).toBe('skipped');
  });

  it("takes an uncalled number that already plays off the telemarketer's list", async () => {
    const { service, prisma } = createService({
      leads: [lead],
      users: [{ phone: '0712345678', createdAt: '2026-01-05T08:00:00Z' }],
      firstCall: null,
    });

    await service.run();

    expect(prisma.lead.update.mock.calls[0][0].data).toMatchObject({
      alreadyRegistered: true,
      assignedToId: null,
      assignedAt: null,
    });
  });

  it('checks sign-up links before looking numbers up one by one', async () => {
    const { service, platform, referrals } = createService({
      leads: [lead],
      linkCredits: 2,
    });

    const result = await service.run();

    expect(result.registered).toBe(2);
    expect(referrals.creditLeads.mock.invocationCallOrder[0]).toBeLessThan(
      platform.findUserByPhone.mock.invocationCallOrder[0],
    );
  });

  describe('a newly saved sign-up link', () => {
    const since = new Date('2026-10-01T00:00:00Z');
    const row = (id: string, createdAt: string) => ({
      _id: id,
      userID: 'p1',
      phone: '0700000001',
      type: 'deposit',
      status: 'success',
      amount: '100',
      createdAt,
    });
    const pages: Record<number, unknown[]> = {
      1: [row('t1', '2026-12-07T08:00:00Z')],
      2: [row('t2', '2026-11-01T08:00:00Z')],
      3: [row('t3', '2026-09-01T08:00:00Z')],
    };

    it('reads older transactions back to the first sign-up, then stops for good', async () => {
      const { service, platform, referrals, store } = createService({});
      referrals.pendingHistory.mockResolvedValue({
        linkIds: ['link-1'],
        since,
      });
      platform.listTransactions.mockReset();
      platform.listTransactions.mockImplementation(async (page: number) => ({
        transactions: pages[page] ?? [],
      }));

      await service.run();

      const history = referrals.recordTransactions.mock.calls.at(-1)![0];
      expect(history.map((item: { id: string }) => item.id)).toEqual([
        't1',
        't2',
      ]);
      expect(referrals.markHistoryRead).toHaveBeenCalledWith(['link-1']);
      expect(store.has('leads:tracking:history')).toBe(false);
    });

    it('carries on next run from where it stopped when the past is long', async () => {
      const { service, platform, referrals, store } = createService({});
      referrals.pendingHistory.mockResolvedValue({
        linkIds: ['link-1'],
        since,
      });
      platform.listTransactions.mockReset();
      platform.listTransactions.mockResolvedValue({
        transactions: [row('t1', '2026-12-07T08:00:00Z')],
      });

      await service.run();

      expect(referrals.markHistoryRead).not.toHaveBeenCalled();
      expect(JSON.parse(store.get('leads:tracking:history')!)).toEqual({
        links: 'link-1',
        page: 101,
        linkIds: ['link-1'],
      });
    });

    it('reads the whole history once, to know when every player last deposited', async () => {
      const { service, platform, referrals, prisma, store, teams } =
        createService({ wholeHistory: true });
      platform.listTransactions.mockReset();
      platform.listTransactions.mockImplementation(async (page: number) => ({
        transactions: pages[page] ?? [],
      }));

      await service.run();

      // Every page to the end, not only back to some date.
      expect(platform.listTransactions).toHaveBeenCalledWith(4, 100);
      expect(store.has('leads:tracking:deposit-history-done')).toBe(true);
      // Players are remembered by a hash, never by the number.
      const written = JSON.stringify(prisma.$executeRaw.mock.calls);
      expect(written).not.toContain('254700000001');
      expect(written).not.toContain('0700000001');
      expect(referrals.markHistoryRead).toHaveBeenCalled();
      // Then every number is sorted into its team.
      expect(teams.sync).toHaveBeenCalledTimes(1);
    });

    it('has nothing to read when nobody signed up through it', async () => {
      const { service, referrals } = createService({});
      referrals.pendingHistory.mockResolvedValue({
        linkIds: ['link-1'],
        since: null,
      });

      await service.run();

      expect(referrals.markHistoryRead).toHaveBeenCalledWith(['link-1']);
    });
  });

  it('ignores a deposit made before the first call', async () => {
    const { service, prisma } = createService({
      depositLeads: [
        { ...lead, registeredAt: new Date('2026-12-03T08:00:00Z') },
      ],
      transactions: [
        {
          phone: '0712345678',
          type: 'deposit',
          status: 'success',
          createdAt: '2026-12-01T09:59:00Z',
        },
      ],
    });
    // Stop point is the first call, so the page is read but the deposit is too early.
    const result = await service.run();

    expect(result.deposited).toBe(0);
    expect(prisma.lead.update).not.toHaveBeenCalled();
  });

  it('counts that deposit when the player came through a sign-up link', async () => {
    const registeredAt = new Date('2026-12-01T08:00:00Z');
    const { service, prisma } = createService({
      depositLeads: [{ ...lead, registeredAt }],
      linkCredits: 1,
      linkedSince: registeredAt,
      transactions: [
        {
          phone: '0712345678',
          type: 'deposit',
          status: 'success',
          createdAt: '2026-12-01T09:59:00Z',
        },
      ],
    });
    prisma.lead.findUnique.mockResolvedValue({
      creditedToId: 'user-1',
      viaReferral: true,
      registeredAt,
    });

    const result = await service.run();

    expect(result).toMatchObject({ registered: 1, deposited: 1 });
    expect(prisma.lead.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ creditedToId: 'user-1' }),
      }),
    );
  });
});

describe('platform records', () => {
  it('matches the player by phone, not by anything else the search found', () => {
    const reply = {
      users: [
        { phone: '0700111222', createdAt: '2026-01-01T00:00:00Z' },
        { phone: '0712345678', createdAt: '2026-02-02T00:00:00Z' },
      ],
    };
    expect(findPlayer(reply, '254712345678')?.registeredAt).toEqual(
      new Date('2026-02-02T00:00:00Z'),
    );
    expect(findPlayer(reply, '254799999999')).toBeNull();
    expect(findPlayer(null, '254712345678')).toBeNull();
  });

  it('keeps only successful deposits', () => {
    const { deposits, times } = readTransactions({
      transactions: [
        {
          phone: '0712345678',
          type: 'deposit',
          status: 'success',
          createdAt: '2026-12-04T09:00:00Z',
        },
        {
          phone: '0712345678',
          type: 'deposit',
          status: 'failed',
          createdAt: '2026-12-04T08:00:00Z',
        },
      ],
    });
    expect(deposits).toEqual([
      { phone: '254712345678', at: new Date('2026-12-04T09:00:00Z') },
    ]);
    expect(times).toHaveLength(2);
  });

  it('sends Kenyan numbers the way the platform stores them', () => {
    expect(toPlatformPhone('254712345678')).toBe('0712345678');
    expect(toPlatformPhone('255712345678')).toBe('255712345678');
  });
});
