import { ForbiddenException } from '@nestjs/common';
import {
  categoryFor,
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
      leadTeams: { quietDays: 21 },
    });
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
      },
      lead: {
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
      leadTeams: { quietDays: 30 },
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
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'lead.category_moved' }),
      tx,
    );

    // AUTO hands it back to the system without choosing a category.
    await service.move({ leadIds: ['lead-1'], category: 'AUTO' }, lead);
    expect(tx.lead.updateMany.mock.calls[1][0].data).toEqual({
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
