import { BadRequestException, NotFoundException } from '@nestjs/common';
import { LeadPerformanceService, tallyWeeks } from './lead-performance.service';
import { AuthUser } from '@/types/auth-user.interface';

const viewer: AuthUser = {
  userId: 'user-fin',
  sessionId: 'session-1',
  organizationId: 'org-1',
  roles: ['FINANCE'],
  permissions: ['telemarketing:report:read'],
  requestId: 'request-1',
};
const amina = {
  id: 'user-a',
  firstName: 'Amina',
  lastName: 'Otieno',
  email: 'amina@example.com',
  status: 'ACTIVE',
};

/** Results in the order the service asks: calls, numbers, reached, outcomes, registered, deposited. */
function createService(
  results: unknown[][] = [[], [], [], [], [], []],
  settings?: object,
) {
  const queryRaw = jest.fn();
  for (const result of results) queryRaw.mockResolvedValueOnce(result);
  // Deposit amounts, asked for last.
  queryRaw.mockResolvedValue([
    { userId: 'user-a', own: true, amount: '1500.50' },
  ]);
  const prisma = {
    $queryRaw: queryRaw,
    user: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(amina),
    },
    telemarketerTeam: { findMany: jest.fn().mockResolvedValue([]) },
    organization: {
      findUnique: jest.fn().mockResolvedValue({ settings: settings ?? {} }),
    },
  };
  const leads = { telemarketers: jest.fn().mockResolvedValue([amina]) };
  const service = new LeadPerformanceService(prisma as never, leads as never);
  return { service, prisma, leads };
}

describe('LeadPerformanceService', () => {
  it('gives every day in the period, with zero on a quiet day', async () => {
    const { service } = createService([
      [
        {
          day: '2026-12-02',
          userId: 'user-a',
          own: true,
          calls: 40,
          numbers: 35,
        },
      ],
      [{ userId: 'user-a', numbers: 35 }],
      [{ numbers: 35 }],
      [{ userId: 'user-a', outcome: 'INTERESTED', count: 6 }],
      [{ day: '2026-12-03', userId: 'user-a', own: true, count: 2 }],
      [{ day: '2026-12-03', userId: 'user-a', own: true, count: 1 }],
    ]);

    const result = await service.team(
      { from: '2026-12-01', to: '2026-12-03' },
      viewer,
    );

    expect(result.days).toEqual([
      { date: '2026-12-01', calls: 0, registered: 0, deposited: 0 },
      { date: '2026-12-02', calls: 40, registered: 0, deposited: 0 },
      { date: '2026-12-03', calls: 0, registered: 2, deposited: 1 },
    ]);
    expect(result.totals).toEqual({
      calls: 40,
      numbers: 35,
      registered: 2,
      deposited: 1,
      activeDays: 1,
      callsPerActiveDay: 40,
      depositAmount: '1500.50',
    });
    expect(result.people).toEqual([
      expect.objectContaining({
        id: 'user-a',
        calls: 40,
        numbers: 35,
        activeDays: 1,
        interested: 6,
        registered: 2,
        deposited: 1,
      }),
    ]);
  });

  it('still lists someone who has left the team but worked in the period', async () => {
    const { service, prisma } = createService([
      [
        {
          day: '2026-12-02',
          userId: 'user-gone',
          own: true,
          calls: 5,
          numbers: 5,
        },
      ],
      [{ userId: 'user-gone', numbers: 5 }],
      [{ numbers: 5 }],
      [],
      [],
      [],
    ]);
    prisma.user.findMany.mockResolvedValue([
      { ...amina, id: 'user-gone', firstName: 'Brian' },
    ]);

    const result = await service.team(
      { from: '2026-12-01', to: '2026-12-03' },
      viewer,
    );

    expect(result.people.map((person) => [person.id, person.calls])).toEqual([
      ['user-a', 0],
      ['user-gone', 5],
    ]);
  });

  it('defaults to the last 30 days', async () => {
    const { service } = createService();

    const result = await service.team({}, viewer);

    expect(result.days).toHaveLength(30);
    expect(result.days[29].date).toBe(result.to);
  });

  it('refuses a period that runs backwards or is longer than a year', async () => {
    const { service } = createService();

    await expect(
      service.team({ from: '2026-12-05', to: '2026-12-01' }, viewer),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.team({ from: '2025-01-01', to: '2026-12-01' }, viewer),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('reports one person with every outcome, and only inside the company', async () => {
    const { service, prisma } = createService([
      [
        {
          day: '2026-12-01',
          userId: 'user-a',
          own: true,
          calls: 3,
          numbers: 3,
        },
      ],
      [{ userId: 'user-a', numbers: 3 }],
      [{ numbers: 3 }],
      [{ userId: 'user-a', outcome: 'NO_ANSWER', count: 3 }],
      [],
      [],
    ]);

    const result = await service.person(
      'user-a',
      { from: '2026-12-01', to: '2026-12-01' },
      viewer,
    );

    expect(result.outcomes).toEqual(
      expect.objectContaining({ NO_ANSWER: 3, INTERESTED: 0 }),
    );
    expect(prisma.user.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'user-a',
          memberships: { some: { organizationId: 'org-1' } },
        },
      }),
    );

    prisma.user.findFirst.mockResolvedValue(null);
    await expect(service.person('user-x', {}, viewer)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('adds days up into Monday-to-Sunday weeks', () => {
    const day = (date: string, calls: number) => ({
      date,
      calls,
      registered: 1,
      deposited: 0,
    });

    // 2026-11-29 is a Sunday, 2026-11-30 a Monday.
    expect(
      tallyWeeks([
        day('2026-11-29', 10),
        day('2026-11-30', 20),
        day('2026-12-01', 0),
      ]),
    ).toEqual([
      {
        weekStart: '2026-11-23',
        calls: 10,
        registered: 1,
        deposited: 0,
        activeDays: 1,
      },
      {
        weekStart: '2026-11-30',
        calls: 20,
        registered: 2,
        deposited: 0,
        activeDays: 1,
      },
    ]);
  });

  it('counts nothing from before the figures were reset', async () => {
    const { service, prisma } = createService(undefined, {
      leadTeams: { countFrom: '2026-12-02T09:00:00.000Z' },
    });

    const result = await service.team(
      { from: '2026-12-01', to: '2026-12-03' },
      viewer,
    );

    expect(result.countFrom).toEqual(new Date('2026-12-02T09:00:00.000Z'));
    // The period asked for starts on the 1st; the database is asked from the reset.
    const asked = JSON.stringify(prisma.$queryRaw.mock.calls[0]);
    expect(asked).toContain('2026-12-02 09:00:00.000');
    expect(asked).not.toContain('2026-11-30 21:00:00.000');
  });
});
