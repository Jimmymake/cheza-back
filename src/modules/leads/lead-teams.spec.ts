import { ForbiddenException } from '@nestjs/common';
import {
  categoryFor,
  countFromOf,
  withCountFrom,
  firstDepositDaysOf,
  phoneHash,
  quietDaysOf,
  teamFromDepartment,
  teamsOf,
  withQuietDays,
} from './lead-teams';
import { LeadTeamsService } from './lead-teams.service';
import { AuthUser } from '@/types/auth-user.interface';

const now = new Date('2026-12-09T09:00:00Z');
const daysAgo = (days: number) =>
  new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

const lead: AuthUser = {
  userId: 'user-lead',
  sessionId: 'session-1',
  organizationId: 'org-1',
  roles: ['TELEMARKETER_LEAD'],
  permissions: ['lead:read:all', 'lead:assign'],
  requestId: 'request-1',
};

describe('telemarketing teams', () => {
  it('sorts a number by what ChezaScore shows about its owner', () => {
    const sort = (registeredAt: Date | null, lastDepositAt: Date | null) =>
      categoryFor({ registeredAt, lastDepositAt }, 14, now);

    // Not a player yet.
    expect(sort(null, null)).toBe('ACQUISITION');
    // Registered, never paid in.
    expect(sort(daysAgo(40), null)).toBe('CONVERSION');
    // Paid in recently: nobody calls.
    expect(sort(daysAgo(40), daysAgo(3))).toBe('ACTIVE');
    expect(sort(daysAgo(40), daysAgo(13))).toBe('ACTIVE');
    // Gone quiet.
    expect(sort(daysAgo(40), daysAgo(15))).toBe('RETENTION');
    // A deposit proves a player even before the registration was looked up.
    expect(sort(null, daysAgo(30))).toBe('RETENTION');
  });

  it('follows the number of quiet days the admin chose', () => {
    const facts = { registeredAt: daysAgo(90), lastDepositAt: daysAgo(10) };
    expect(categoryFor(facts, 14, now)).toBe('ACTIVE');
    expect(categoryFor(facts, 7, now)).toBe('RETENTION');

    expect(quietDaysOf(null)).toBe(14);
    expect(quietDaysOf({ leadTeams: { quietDays: 30 } })).toBe(30);
    expect(quietDaysOf({ leadTeams: { quietDays: 0 } })).toBe(14);
    // Saving it leaves the company's other settings alone.
    expect(withQuietDays({ leadSchedule: { enabled: true } }, 21)).toEqual({
      leadSchedule: { enabled: true },
      leadTeams: { quietDays: 21, firstDepositDays: 7 },
    });
  });

  it('leaves a new player with whoever brought them in for the days chosen', () => {
    const fresh = {
      registeredAt: daysAgo(3),
      lastDepositAt: null,
      withAcquisition: true,
    };
    expect(categoryFor(fresh, 14, now)).toBe('ACQUISITION');
    // The days are over, or nobody brought the player in.
    expect(categoryFor(fresh, 14, now, 2)).toBe('CONVERSION');
    expect(categoryFor({ ...fresh, withAcquisition: false }, 14, now)).toBe(
      'CONVERSION',
    );
    expect(firstDepositDaysOf(null)).toBe(7);
    expect(firstDepositDaysOf({ leadTeams: { firstDepositDays: 3 } })).toBe(3);
  });

  it("takes a person's team from the sub-department they are placed in", async () => {
    expect(teamFromDepartment('Conversion')).toBe('CONVERSION');
    expect(teamFromDepartment(' retention ')).toBe('RETENTION');
    // Still in plain Telemarketers, or nowhere: Acquisition, as before.
    expect(teamFromDepartment('Telemarketers')).toBe('ACQUISITION');
    expect(teamFromDepartment(null)).toBe('ACQUISITION');

    const prisma = {
      employee: {
        findMany: jest.fn().mockResolvedValue([
          { userId: 'user-a', department: { name: 'Retention' } },
          { userId: 'user-b', department: { name: 'Telemarketers' } },
        ]),
      },
    };
    const teams = await teamsOf(prisma as never, 'org-1', [
      'user-a',
      'user-b',
      'user-c',
    ]);
    expect([...teams]).toEqual([
      ['user-a', 'RETENTION'],
      ['user-b', 'ACQUISITION'],
      ['user-c', 'ACQUISITION'],
    ]);
  });

  it('keeps players by a hash of the number', () => {
    expect(phoneHash('254712345678')).toMatch(/^[0-9a-f]{64}$/);
    expect(phoneHash('254712345678')).not.toContain('712345678');
    expect(phoneHash('254712345678')).toBe(phoneHash('254712345678'));
  });
});

describe('LeadTeamsService', () => {
  function createService(allPlayers = false) {
    const tx = {
      organization: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({ settings: { a: 1 } }),
        update: jest.fn().mockResolvedValue({}),
      },
      lead: { updateMany: jest.fn().mockResolvedValue({ count: 3 }) },
    };
    const prisma = {
      $executeRaw: jest.fn().mockResolvedValue(0),
      $transaction: jest.fn(async (run: (client: typeof tx) => unknown) =>
        run(tx),
      ),
      organization: {
        findUniqueOrThrow: jest
          .fn()
          .mockResolvedValue({ settings: { leadTeams: { quietDays: 21 } } }),
        findMany: jest.fn().mockResolvedValue([{ id: 'org-1' }]),
      },
      telemarketerTeam: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue({}),
        update: jest.fn().mockResolvedValue({}),
      },
      leadCredit: {
        createMany: jest.fn(async ({ data }: { data: unknown[] }) => ({
          count: data.length,
        })),
      },
      lead: {
        findMany: jest.fn().mockResolvedValue([]),
        groupBy: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(7),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      employee: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const audit = { log: jest.fn().mockResolvedValue(undefined) };
    const leads = {
      telemarketers: jest.fn().mockResolvedValue([
        { id: 'user-a', status: 'ACTIVE', team: 'ACQUISITION' },
        { id: 'user-b', status: 'ACTIVE', team: 'RETENTION' },
        { id: 'user-c', status: 'SUSPENDED', team: 'RETENTION' },
      ]),
    };
    const config = { get: jest.fn().mockReturnValue(allPlayers) };
    const service = new LeadTeamsService(
      prisma as never,
      audit as never,
      leads as never,
      config as never,
    );
    return { service, prisma, tx, audit };
  }

  it('shows each team with its people and the numbers waiting for it', async () => {
    const { service, prisma } = createService();
    prisma.lead.groupBy.mockResolvedValue([
      { category: 'ACQUISITION', assignedToId: null, _count: { _all: 900 } },
      { category: 'ACQUISITION', assignedToId: 'user-a', _count: { _all: 50 } },
      { category: 'RETENTION', assignedToId: null, _count: { _all: 40 } },
      { category: 'ACTIVE', assignedToId: null, _count: { _all: 12 } },
    ]);

    const overview = await service.overview(lead);

    expect(overview).toMatchObject({
      quietDays: 21,
      allPlayers: false,
      checking: 7,
      active: 12,
    });
    expect(overview.teams).toEqual([
      { team: 'ACQUISITION', people: 1, total: 950, pool: 900 },
      { team: 'CONVERSION', people: 0, total: 0, pool: 0 },
      // The suspended person is not counted.
      { team: 'RETENTION', people: 1, total: 40, pool: 40 },
    ]);
  });

  it('lets only the Super Admin choose the quiet days', async () => {
    const { service, tx } = createService();
    await expect(
      service.updateSettings({ quietDays: 30 }, lead),
    ).rejects.toBeInstanceOf(ForbiddenException);

    await service.updateSettings(
      { quietDays: 30 },
      { ...lead, roles: ['SUPER_ADMIN'] },
    );
    expect(tx.organization.update.mock.calls[0][0].data.settings).toEqual({
      a: 1,
      leadTeams: { quietDays: 30, firstDepositDays: 7 },
    });
  });

  it('pins a number moved by hand and puts it back in the pool', async () => {
    const { service, tx, audit } = createService();

    expect(
      await service.move({ leadIds: ['lead-1'], category: 'RETENTION' }, lead),
    ).toEqual({ moved: 3 });
    expect(tx.lead.updateMany.mock.calls[0][0].data).toEqual({
      category: 'RETENTION',
      categoryPinned: true,
      assignedToId: null,
      assignedAt: null,
      // Whoever had the player no longer gains from it.
      ownerId: null,
      ownerTeam: null,
      ownerSince: null,
      leftAcquisition: true,
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'lead.category_moved' }),
      tx,
    );

    // AUTO hands it back to the system without choosing a category.
    await service.move({ leadIds: ['lead-1'], category: 'AUTO' }, lead);
    // The day it moved on is written once, right after the move itself.
    expect(tx.lead.updateMany.mock.calls[1][0]).toEqual(
      expect.objectContaining({
        where: expect.objectContaining({ leftAcquisitionAt: null }),
        data: { leftAcquisitionAt: expect.any(Date) },
      }),
    );
    expect(tx.lead.updateMany.mock.calls[2][0].data).toEqual({
      categoryPinned: false,
      assignedToId: null,
      assignedAt: null,
    });
  });

  it('takes back numbers held by someone of another team', async () => {
    const { service, prisma } = createService();
    prisma.lead.groupBy.mockResolvedValue([
      { organizationId: 'org-1', assignedToId: 'user-a' },
    ]);
    // The Super Admin moved this person to Conversion.
    prisma.employee.findMany.mockResolvedValue([
      { userId: 'user-a', department: { name: 'Conversion' } },
    ]);
    prisma.lead.updateMany.mockResolvedValue({ count: 50 });

    const result = await service.sync(now);

    expect(prisma.lead.updateMany).toHaveBeenCalledWith({
      where: {
        organizationId: 'org-1',
        deletedAt: null,
        assignedToId: 'user-a',
        category: { not: 'CONVERSION' },
      },
      data: { assignedToId: null, assignedAt: null },
    });
    expect(result.returned).toBe(50);
  });
});

describe('resetting the figures', () => {
  it('keeps the reset moment when the other settings are saved, and can be undone', () => {
    const reset = withCountFrom(
      { leadTeams: { quietDays: 21 } },
      new Date('2026-12-09T10:00:00Z'),
    ) as never;
    expect(countFromOf(reset)).toEqual(new Date('2026-12-09T10:00:00Z'));
    expect(quietDaysOf(reset)).toBe(21);
    // Changing the quiet days later does not bring the old figures back.
    expect(countFromOf(withQuietDays(reset, 30) as never)).toEqual(
      new Date('2026-12-09T10:00:00Z'),
    );
    expect(countFromOf(withCountFrom(reset, null) as never)).toBeNull();
    expect(countFromOf(null)).toBeNull();
  });
});

describe('what counts for whom', () => {
  function createService(leads: unknown[]) {
    const prisma = {
      lead: { findMany: jest.fn().mockResolvedValue(leads) },
      leadCredit: {
        createMany: jest.fn(async ({ data }: { data: unknown[] }) => ({
          count: data.length,
        })),
      },
    };
    const service = new LeadTeamsService(
      prisma as never,
      {} as never,
      {} as never,
      { get: jest.fn() } as never,
    );
    return { service, prisma };
  }
  const at = (day: string) => new Date(`${day}T10:00:00Z`);

  it('counts a deposit once, for whoever the player belongs to, from the day they became theirs', async () => {
    const { service, prisma } = createService([
      {
        id: 'lead-1',
        organizationId: 'org-1',
        phone: '254700000001',
        ownerId: 'user-a',
        ownerTeam: 'ACQUISITION',
        ownerSince: at('2026-12-05'),
      },
    ]);

    await service.creditDeposits([
      // Before the player was theirs: nobody's.
      {
        id: 'tx-0',
        phone: '254700000001',
        amount: '50.00',
        at: at('2026-12-01'),
      },
      {
        id: 'tx-1',
        phone: '254700000001',
        amount: '100.00',
        at: at('2026-12-06'),
      },
      // No id from the platform: it cannot be told apart, so it is left out.
      { phone: '254700000001', amount: '70.00', at: at('2026-12-07') },
      // Someone else's player.
      {
        id: 'tx-9',
        phone: '254700000009',
        amount: '10.00',
        at: at('2026-12-06'),
      },
    ]);

    expect(prisma.leadCredit.createMany).toHaveBeenCalledWith({
      data: [
        {
          organizationId: 'org-1',
          userId: 'user-a',
          team: 'ACQUISITION',
          kind: 'DEPOSIT',
          // The platform's transaction id: the same deposit never counts twice.
          key: 'tx-1',
          leadId: 'lead-1',
          amount: '100.00',
          occurredAt: at('2026-12-06'),
        },
      ],
      skipDuplicates: true,
    });
  });

  it("counts nothing for a player who is nobody's", async () => {
    const { service, prisma } = createService([]);
    await service.creditDeposits([
      {
        id: 'tx-1',
        phone: '254700000001',
        amount: '100.00',
        at: at('2026-12-06'),
      },
    ]);
    expect(prisma.leadCredit.createMany).not.toHaveBeenCalled();
  });
});
