import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { readReferrals, readTransactions } from './platform-records';
import { ReferralsService, parseReferralCode } from './referrals.service';
import { AuthUser } from '@/types/auth-user.interface';

const telemarketer: AuthUser = {
  userId: 'user-tm',
  sessionId: 'session-1',
  organizationId: 'org-1',
  roles: ['TELEMARKETER'],
  permissions: ['referral:read'],
  requestId: 'request-1',
};

const manager: AuthUser = {
  ...telemarketer,
  userId: 'user-lead',
  roles: ['TELEMARKETER_LEAD'],
  permissions: ['referral:read', 'referral:read:all', 'referral:manage'],
};

function createService() {
  const tx = {
    referralLink: {
      delete: jest.fn().mockResolvedValue({}),
      create: jest.fn().mockResolvedValue({}),
    },
  };
  const prisma = {
    referralLink: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn().mockResolvedValue(null),
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({}),
    },
    referralSignup: {
      findMany: jest.fn().mockResolvedValue([]),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    referralTransaction: {
      createMany: jest.fn(async ({ data }: { data: unknown[] }) => ({
        count: data.length,
      })),
    },
    // Nobody is placed in a team, so everyone works Acquisition.
    employee: { findMany: jest.fn().mockResolvedValue([]) },
    $queryRaw: jest.fn().mockResolvedValue([]),
    $transaction: jest.fn(async (run: (client: typeof tx) => unknown) =>
      run(tx),
    ),
  };
  const platform = {
    isConfigured: jest.fn().mockReturnValue(true),
    findReferralCodeOwner: jest
      .fn()
      .mockResolvedValue({ users: [{ referralCode: '34A4P1VY' }] }),
    listSignupsByReferralCode: jest.fn().mockResolvedValue({ users: [] }),
  };
  const audit = { log: jest.fn().mockResolvedValue(undefined) };
  const leads = {
    telemarketers: jest.fn().mockResolvedValue([
      { id: 'user-tm', firstName: 'T', lastName: 'M', team: 'ACQUISITION' },
      { id: 'user-new', firstName: 'N', lastName: 'W', team: 'ACQUISITION' },
      { id: 'user-conv', firstName: 'C', lastName: 'V', team: 'CONVERSION' },
    ]),
  };
  const service = new ReferralsService(
    prisma as never,
    platform as never,
    audit as never,
    leads as never,
  );
  return { service, prisma, tx, platform, audit };
}

describe('referral links', () => {
  it('reads the code out of a whole link or takes a bare code', () => {
    expect(
      parseReferralCode('https://www.Chezascore.com/register?ref=34A4P1VY'),
    ).toBe('34A4P1VY');
    expect(parseReferralCode('www.chezascore.com/register?ref=34A4P1VY')).toBe(
      '34A4P1VY',
    );
    expect(parseReferralCode(' 34A4P1VY ')).toBe('34A4P1VY');
    expect(parseReferralCode('https://www.chezascore.com/register')).toBeNull();
    expect(parseReferralCode('not a code!')).toBeNull();
  });

  it('lets the lead give a telemarketer a link, in the platform spelling', async () => {
    const { service, tx, audit, platform } = createService();

    await service.addFor(
      'user-tm',
      'chezascore.com/register?ref=34a4p1vy',
      manager,
    );

    expect(platform.findReferralCodeOwner).toHaveBeenCalledWith('34a4p1vy');
    expect(tx.referralLink.create).toHaveBeenCalledWith({
      data: { organizationId: 'org-1', userId: 'user-tm', code: '34A4P1VY' },
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'referral.link_set',
        actorId: 'user-lead',
        metadata: { forUserId: 'user-tm' },
      }),
      tx,
    );
  });

  it('no longer lets a telemarketer add or remove a link themselves', async () => {
    const { service, tx } = createService();

    await expect(
      service.addMine('34A4P1VY', telemarketer),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.addFor('user-tm', '34A4P1VY', telemarketer),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.removeMine('link-1', telemarketer),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.removeFor('link-1', telemarketer),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.referralLink.create).not.toHaveBeenCalled();
    expect(tx.referralLink.delete).not.toHaveBeenCalled();
  });

  it('gives links only to Acquisition telemarketers of this company', async () => {
    const { service, tx } = createService();

    await expect(
      service.addFor('user-stranger', '34A4P1VY', manager),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.addFor('user-conv', '34A4P1VY', manager),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.referralLink.create).not.toHaveBeenCalled();
  });

  it('adds a second link without touching the first', async () => {
    const { service, prisma, tx } = createService();
    prisma.referralLink.count.mockResolvedValue(1);

    await service.addFor('user-tm', '34A4P1VY', manager);

    expect(tx.referralLink.create).toHaveBeenCalledTimes(1);
    expect(tx.referralLink.delete).not.toHaveBeenCalled();
  });

  it('refuses the same link twice, and more links than the limit', async () => {
    const twice = createService();
    twice.prisma.referralLink.findUnique.mockResolvedValue({
      userId: 'user-tm',
    });
    await expect(
      twice.service.addFor('user-tm', '34A4P1VY', manager),
    ).rejects.toBeInstanceOf(ConflictException);

    const full = createService();
    full.prisma.referralLink.count.mockResolvedValue(10);
    await expect(
      full.service.addFor('user-tm', '34A4P1VY', manager),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(full.tx.referralLink.create).not.toHaveBeenCalled();
  });

  it("lets the lead remove anyone's link in the company", async () => {
    const { service, prisma, tx, audit } = createService();
    await expect(service.removeFor('link-9', manager)).rejects.toBeInstanceOf(
      NotFoundException,
    );

    prisma.referralLink.findFirst.mockResolvedValue({
      id: 'link-1',
      code: '34A4P1VY',
      userId: 'user-tm',
    });
    await service.removeFor('link-1', manager);

    expect(prisma.referralLink.findFirst).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { id: 'link-1', organizationId: 'org-1' },
      }),
    );
    expect(tx.referralLink.delete).toHaveBeenCalledWith({
      where: { id: 'link-1' },
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'referral.link_removed',
        metadata: { forUserId: 'user-tm' },
      }),
      tx,
    );
  });

  it('lists every Acquisition telemarketer, with or without a link', async () => {
    const { service, prisma } = createService();
    prisma.referralLink.findMany.mockResolvedValue([
      {
        id: 'link-1',
        userId: 'user-tm',
        code: '34A4P1VY',
        createdAt: new Date('2026-12-01T08:00:00Z'),
        signupsSyncedAt: null,
        historyReadAt: null,
      },
    ]);

    const people = await service.managed(manager);

    expect(people.map((person) => [person.id, person.links.length])).toEqual([
      ['user-tm', 1],
      ['user-new', 0],
    ]);
  });

  it('adds up every link a person has', async () => {
    const { service, prisma } = createService();
    const link = { createdAt: new Date(), signupsSyncedAt: null };
    prisma.referralLink.findMany.mockResolvedValue([
      { ...link, id: 'link-1', code: 'AAAA1111' },
      { ...link, id: 'link-2', code: 'BBBB2222' },
    ]);
    const row = { depositCount: 1, withdrawals: '0', withdrawalCount: 0 };
    prisma.$queryRaw.mockResolvedValue([
      { ...row, linkId: 'link-1', signups: 3, depositors: 1, deposits: '500' },
      {
        ...row,
        linkId: 'link-2',
        signups: 2,
        depositors: 1,
        deposits: '250.5',
      },
    ]);

    const mine = await service.mine(telemarketer);

    expect(mine.links.map((item) => item.code)).toEqual([
      'AAAA1111',
      'BBBB2222',
    ]);
    expect(mine.stats).toMatchObject({
      signups: 5,
      depositors: 2,
      deposits: '750.50',
    });
  });

  it('refuses a code the platform does not know, or one a colleague uses', async () => {
    const unknown = createService();
    unknown.platform.findReferralCodeOwner.mockResolvedValue({ users: [] });
    await expect(
      unknown.service.addFor('user-tm', 'ZZZZ9999', manager),
    ).rejects.toBeInstanceOf(BadRequestException);

    const taken = createService();
    taken.prisma.referralLink.findUnique.mockResolvedValue({
      userId: 'user-other',
    });
    await expect(
      taken.service.addFor('user-tm', '34A4P1VY', manager),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(taken.tx.referralLink.create).not.toHaveBeenCalled();
  });

  it('keeps only players who signed up with exactly this code', () => {
    const referrals = readReferrals(
      {
        users: [
          {
            _id: 'p1',
            createdAt: '2026-12-01T08:00:00Z',
            referredByCode: '34A4P1VY',
          },
          // The owner of the code turns up in the same search.
          {
            _id: 'p2',
            createdAt: '2026-11-01T08:00:00Z',
            referralCode: '34A4P1VY',
          },
          {
            _id: 'p3',
            createdAt: '2026-12-02T08:00:00Z',
            referredByCode: 'OTHER123',
          },
        ],
      },
      '34A4P1VY',
    );

    expect(referrals.map((referral) => referral.userId)).toEqual(['p1']);
  });

  it('counts successful deposits and withdrawals of referred players only', async () => {
    const { service, prisma } = createService();
    prisma.referralSignup.findMany.mockResolvedValue([
      { id: 'signup-1', platformUserId: 'p1' },
    ]);
    const { movements } = readTransactions({
      transactions: [
        {
          _id: 't1',
          userID: 'p1',
          phone: '0712345678',
          type: 'deposit',
          status: 'success',
          amount: '500',
          createdAt: '2026-12-04T08:00:00Z',
        },
        {
          _id: 't2',
          userID: 'p1',
          phone: '0712345678',
          type: 'withdrawal',
          status: 'success',
          amount: '120.5',
          createdAt: '2026-12-04T09:00:00Z',
        },
        {
          _id: 't3',
          userID: 'p1',
          phone: '0712345678',
          type: 'deposit',
          status: 'failed',
          amount: '900',
          createdAt: '2026-12-04T09:30:00Z',
        },
        {
          _id: 't4',
          userID: 'p9',
          phone: '0700000000',
          type: 'deposit',
          status: 'success',
          amount: '50',
          createdAt: '2026-12-04T10:00:00Z',
        },
      ],
    });

    const saved = await service.recordTransactions(movements);

    expect(saved).toBe(2);
    expect(prisma.referralTransaction.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          signupId: 'signup-1',
          platformTransactionId: 't1',
          type: 'DEPOSIT',
          amount: '500.00',
        }),
        expect.objectContaining({
          signupId: 'signup-1',
          platformTransactionId: 't2',
          type: 'WITHDRAWAL',
          amount: '120.50',
        }),
      ],
      // Reading the same transaction again must not count it twice.
      skipDuplicates: true,
    });
  });

  it("keeps the player's number so the same person can be found among the leads", () => {
    const [referral] = readReferrals(
      {
        users: [
          {
            _id: 'p1',
            phone: '0712345678',
            createdAt: '2026-12-01T08:00:00Z',
            referredByCode: '34A4P1VY',
          },
        ],
      },
      '34A4P1VY',
    );

    expect(referral.phone).toBe('254712345678');
  });

  it('marks the leads that registered through a link, in one update', async () => {
    const { service, prisma } = createService();
    prisma.$queryRaw.mockResolvedValueOnce([
      { registered_at: new Date('2026-12-03T08:00:00Z') },
      { registered_at: new Date('2026-12-01T08:00:00Z') },
    ]);

    expect(await service.creditLeads()).toEqual({
      credited: 2,
      since: new Date('2026-12-01T08:00:00Z'),
    });
  });

  it('shows nothing, not an error, before a link is saved', async () => {
    const { service } = createService();

    expect(await service.mine(telemarketer)).toEqual({
      links: [],
      stats: expect.objectContaining({ signups: 0, deposits: '0.00' }),
      allowed: true,
      // A telemarketer's links are added for them.
      canEdit: false,
    });
  });
});
