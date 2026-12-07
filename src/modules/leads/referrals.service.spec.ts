import { BadRequestException, ConflictException } from '@nestjs/common';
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

function createService() {
  const tx = {
    referralLink: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      create: jest.fn().mockResolvedValue({}),
    },
  };
  const prisma = {
    referralLink: {
      findUnique: jest.fn().mockResolvedValue(null),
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
  const service = new ReferralsService(
    prisma as never,
    platform as never,
    audit as never,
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

  it('saves a link the platform knows, in the platform spelling', async () => {
    const { service, tx, audit, platform } = createService();

    await service.setMine('chezascore.com/register?ref=34a4p1vy', telemarketer);

    expect(platform.findReferralCodeOwner).toHaveBeenCalledWith('34a4p1vy');
    expect(tx.referralLink.create).toHaveBeenCalledWith({
      data: { organizationId: 'org-1', userId: 'user-tm', code: '34A4P1VY' },
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'referral.link_set' }),
      tx,
    );
  });

  it('refuses a code the platform does not know, or one a colleague uses', async () => {
    const unknown = createService();
    unknown.platform.findReferralCodeOwner.mockResolvedValue({ users: [] });
    await expect(
      unknown.service.setMine('ZZZZ9999', telemarketer),
    ).rejects.toBeInstanceOf(BadRequestException);

    const taken = createService();
    taken.prisma.referralLink.findUnique.mockResolvedValue({
      userId: 'user-other',
    });
    await expect(
      taken.service.setMine('34A4P1VY', telemarketer),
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
      link: null,
      stats: expect.objectContaining({ signups: 0, deposits: '0.00' }),
    });
  });
});
