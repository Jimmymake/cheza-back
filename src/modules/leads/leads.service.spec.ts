import { BadRequestException } from '@nestjs/common';
import { LeadsService, TRACKING_WINDOW_DAYS } from './leads.service';
import { maxImportRows } from './dto/lead.dto';
import { periodOf, withCountFrom } from './lead-teams';
import { AuthUser } from '@/types/auth-user.interface';

const telemarketer: AuthUser = {
  userId: 'user-tm',
  sessionId: 'session-1',
  organizationId: 'org-1',
  roles: ['TELEMARKETER'],
  permissions: ['lead:read', 'call:create'],
  requestId: 'request-1',
};
const lead: AuthUser = {
  ...telemarketer,
  userId: 'user-lead',
  roles: ['TELEMARKETER_LEAD'],
  permissions: [
    'lead:read',
    'lead:read:all',
    'lead:create',
    'lead:assign',
    'call:create',
  ],
};

function createService() {
  const tx = {
    lead: {
      findMany: jest.fn().mockResolvedValue([]),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      update: jest.fn().mockResolvedValue({}),
    },
    leadCall: { create: jest.fn().mockResolvedValue({ id: 'call-1' }) },
    leadAssignment: { createMany: jest.fn().mockResolvedValue({ count: 0 }) },
  };
  const prisma = {
    lead: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      findFirst: jest.fn(),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    user: { findMany: jest.fn().mockResolvedValue([]) },
    leadCall: { groupBy: jest.fn().mockResolvedValue([]) },
    organization: {
      findUnique: jest.fn().mockResolvedValue({ settings: null }),
    },
    // Where each person is placed decides their team.
    employee: { findMany: jest.fn().mockResolvedValue([]) },
    leadDeposit: {
      groupBy: jest.fn().mockResolvedValue([]),
      aggregate: jest.fn().mockResolvedValue({ _sum: { amount: null } }),
    },
    $queryRaw: jest.fn().mockResolvedValue([]),
    $transaction: jest.fn(async (run: (client: typeof tx) => unknown) =>
      run(tx),
    ),
  };
  const audit = { log: jest.fn().mockResolvedValue(undefined) };
  const service = new LeadsService(prisma as never, audit as never);
  return { service, prisma, tx, audit };
}

describe('LeadsService', () => {
  it("lists one day's numbers: the whole East Africa day, nothing either side", async () => {
    const { service, prisma } = createService();

    await service.findAll({ assignedOn: '2026-12-09' }, telemarketer);

    const { where } = prisma.lead.findMany.mock.calls[0][0];
    expect(where.assignedToId).toBe('user-tm');
    expect(where.assignedAt).toEqual({
      // Midnight in Nairobi is 21:00 the evening before in UTC.
      gte: new Date('2026-12-08T21:00:00Z'),
      lt: new Date('2026-12-09T21:00:00Z'),
    });
  });

  it('takes no more numbers per upload than LEADS_MAX_IMPORT_ROWS allows', async () => {
    const before = process.env.LEADS_MAX_IMPORT_ROWS;
    process.env.LEADS_MAX_IMPORT_ROWS = '2';
    try {
      expect(maxImportRows()).toBe(2);
      const { service } = createService();
      await expect(
        service.import(
          {
            leads: [
              { phone: '0712345671' },
              { phone: '0712345672' },
              { phone: '0712345673' },
            ],
          } as never,
          lead,
        ),
      ).rejects.toMatchObject({ response: { code: 'IMPORT_TOO_LARGE' } });

      process.env.LEADS_MAX_IMPORT_ROWS = 'lots';
      expect(maxImportRows()).toBe(5000);
      process.env.LEADS_MAX_IMPORT_ROWS = '999999';
      expect(maxImportRows()).toBe(20000);
    } finally {
      if (before === undefined) delete process.env.LEADS_MAX_IMPORT_ROWS;
      else process.env.LEADS_MAX_IMPORT_ROWS = before;
    }
  });

  it('shows a telemarketer only the numbers assigned to them', async () => {
    const { service, prisma } = createService();

    await service.findAll({ assignedTo: 'unassigned' }, telemarketer);

    expect(prisma.lead.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          organizationId: 'org-1',
          assignedToId: 'user-tm',
          deletedAt: null,
        }),
      }),
    );
  });

  it("counts only a telemarketer's own numbers in their summary", async () => {
    const { service, prisma } = createService();

    const summary = await service.summary(telemarketer);

    expect(summary.scope).toBe('mine');
    for (const [args] of prisma.lead.count.mock.calls) {
      expect(args.where).toMatchObject({ assignedToId: 'user-tm' });
    }
  });

  it('hides who else held a number from a telemarketer, but not from the lead', async () => {
    const { service, prisma } = createService();
    prisma.lead.findFirst.mockResolvedValue({
      id: 'lead-1',
      assignedToId: 'user-tm',
      assignments: [{ id: 'move-1' }],
    });

    expect((await service.findOne('lead-1', telemarketer)).assignments).toEqual(
      [],
    );
    expect((await service.findOne('lead-1', lead)).assignments).toHaveLength(1);
  });

  it('lets the lead filter to the unassigned pool', async () => {
    const { service, prisma } = createService();

    await service.findAll({ assignedTo: 'unassigned' }, lead);

    expect(prisma.lead.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ assignedToId: null }),
      }),
    );
  });

  it('imports tidy numbers once and reports what it skipped', async () => {
    const { service, tx } = createService();
    tx.lead.findMany.mockResolvedValueOnce([
      { id: 'lead-9', phone: '254722000111', deletedAt: null },
    ]);

    const result = await service.import(
      {
        leads: [
          { phone: '0712 345 678', name: ' Ada ' },
          { phone: '+254712345678' },
          { phone: '0722000111' },
          { phone: 'n/a' },
        ],
      },
      lead,
    );

    expect(result).toEqual({ added: 1, duplicates: 2, invalid: 1 });
    expect(tx.lead.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          phone: '254712345678',
          name: 'Ada',
          assignedToId: null,
        }),
      ],
    });
  });

  it('starts the 30-day watch when a call is reported', async () => {
    const { service, prisma, tx } = createService();
    prisma.lead.findFirst.mockResolvedValue({
      id: 'lead-1',
      assignedToId: 'user-tm',
      registeredAt: null,
    });
    const before = Date.now();

    await service.logCall('lead-1', { outcome: 'INTERESTED' }, telemarketer);

    const data = tx.lead.update.mock.calls[0][0].data;
    const days = (data.trackingUntil.getTime() - before) / 86_400_000;
    expect(Math.round(days)).toBe(TRACKING_WINDOW_DAYS);
    expect(data).toMatchObject({
      lastOutcome: 'INTERESTED',
      lastCalledById: 'user-tm',
      callbackAt: null,
    });
  });

  it('does not let a caller mark a number as registered: the platform decides', async () => {
    const { service, prisma, tx } = createService();
    prisma.lead.findFirst.mockResolvedValue({
      id: 'lead-1',
      assignedToId: 'user-tm',
      registeredAt: null,
    });

    await expect(
      service.logCall(
        'lead-1',
        { outcome: 'ALREADY_REGISTERED' },
        telemarketer,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.lead.update).not.toHaveBeenCalled();
  });

  it("does not let the lead report a call on someone else's number", async () => {
    const { service, prisma } = createService();
    prisma.lead.findFirst.mockResolvedValue({
      id: 'lead-1',
      assignedToId: 'user-tm',
    });

    await expect(
      service.logCall('lead-1', { outcome: 'INTERESTED' }, lead),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('picks the first numbers of a list for the lead to tick in one go', async () => {
    const { service, prisma } = createService();
    prisma.lead.findMany.mockResolvedValue([{ id: 'a' }, { id: 'b' }]);

    const result = await service.firstIds(
      { assignedTo: 'unassigned' },
      140,
      lead,
    );

    expect(result.ids).toEqual(['a', 'b']);
    expect(prisma.lead.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 140,
        where: expect.objectContaining({ assignedToId: null }),
      }),
    );
  });

  it('needs a date for a call back', async () => {
    const { service, prisma } = createService();
    prisma.lead.findFirst.mockResolvedValue({
      id: 'lead-1',
      assignedToId: 'user-tm',
    });

    await expect(
      service.logCall('lead-1', { outcome: 'CALL_BACK' }, telemarketer),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses to assign numbers to someone who is not a telemarketer', async () => {
    const { service } = createService();

    await expect(
      service.assign({ leadIds: ['lead-1'], userId: 'user-x' }, lead),
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe('LeadsService team', () => {
  it('leaves Lead Telemarketers out, even one who is also a telemarketer', async () => {
    const { service, prisma } = createService();

    await service.telemarketers('org-1');

    expect(prisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          roles: {
            some: { organizationId: 'org-1', role: { name: 'TELEMARKETER' } },
            none: {
              organizationId: 'org-1',
              role: { name: 'TELEMARKETER_LEAD' },
            },
          },
        }),
      }),
    );
  });

  it('counts calls, registrations and deposits only from the reset', async () => {
    const { service, prisma } = createService();
    const reset = new Date('2026-12-10T09:00:00.000Z');
    prisma.organization.findUnique.mockResolvedValue({
      settings: withCountFrom(null, reset),
    });
    prisma.user.findMany.mockResolvedValue([
      { id: 'tm-1', firstName: 'A', lastName: 'B', email: 'a@b.c' },
    ]);

    await service.team(lead);

    expect(prisma.leadCall.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ calledAt: { gte: reset } }),
      }),
    );
    const wheres = prisma.lead.groupBy.mock.calls.map(
      ([args]: [{ where: Record<string, unknown> }]) => args.where,
    );
    expect(wheres).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ registeredAt: { gte: reset } }),
        expect.objectContaining({ depositedAt: { gte: reset } }),
      ]),
    );
    // What a person holds now is not a figure: it is not cut off.
    expect(wheres[0]).not.toHaveProperty('registeredAt');
    expect(wheres[0]).not.toHaveProperty('depositedAt');
  });

  it('counts everything when the figures were never reset', async () => {
    const { service, prisma } = createService();
    prisma.user.findMany.mockResolvedValue([
      { id: 'tm-1', firstName: 'A', lastName: 'B', email: 'a@b.c' },
    ]);

    await service.team(lead);

    expect(prisma.leadCall.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ calledAt: { gte: new Date(0) } }),
      }),
    );
  });
});

describe('LeadsService summary for a period', () => {
  it('counts registrations and deposits of the chosen days only, East Africa Time', async () => {
    const { service, prisma } = createService();

    await service.summary(
      lead,
      undefined,
      periodOf('2026-12-10', '2026-12-10'),
    );

    // Thursday 10 December in Nairobi is 21:00 UTC the day before.
    const within = {
      gte: new Date('2026-12-09T21:00:00.000Z'),
      lt: new Date('2026-12-10T21:00:00.000Z'),
    };
    const wheres = prisma.lead.count.mock.calls.map(
      ([args]: [{ where: Record<string, unknown> }]) => args.where,
    );
    expect(wheres).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ registeredAt: within }),
        expect.objectContaining({
          deposits: { some: { occurredAt: within } },
        }),
      ]),
    );
    expect(prisma.leadDeposit.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ occurredAt: within }),
      }),
    );
  });
});

describe('LeadsService bulk delete', () => {
  it('removes only the named numbers, inside the company', async () => {
    const { service, tx, audit } = createService();
    tx.lead.updateMany.mockResolvedValue({ count: 2 });

    const result = await service.removeMany({ leadIds: ['a', 'b'] }, lead);

    expect(result).toEqual({ removed: 2 });
    expect(tx.lead.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          organizationId: 'org-1',
          deletedAt: null,
          id: { in: ['a', 'b'] },
        },
        data: expect.objectContaining({ assignedToId: null }),
      }),
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'lead.bulk_deleted',
        metadata: { count: 2, all: false },
      }),
      tx,
    );
  });

  it('removes every number when asked for all, and logs nothing when none were there', async () => {
    const { service, tx, audit } = createService();

    const result = await service.removeMany({ all: true }, lead);

    expect(result).toEqual({ removed: 0 });
    expect(tx.lead.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organizationId: 'org-1', deletedAt: null },
      }),
    );
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('removes only the numbers one telemarketer holds', async () => {
    const { service, tx, audit } = createService();
    tx.lead.updateMany.mockResolvedValue({ count: 40 });

    const result = await service.removeMany({ assignedToId: 'tm-1' }, lead);

    expect(result).toEqual({ removed: 40 });
    expect(tx.lead.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          organizationId: 'org-1',
          deletedAt: null,
          assignedToId: 'tm-1',
        },
      }),
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: { count: 40, all: false, assignedToId: 'tm-1' },
      }),
      tx,
    );
  });

  it('refuses a request that does not say plainly what to remove', async () => {
    const { service, tx } = createService();

    await expect(service.removeMany({}, lead)).rejects.toThrow(
      BadRequestException,
    );
    await expect(
      service.removeMany({ all: true, assignedToId: 'tm-1' }, lead),
    ).rejects.toThrow(BadRequestException);
    expect(tx.lead.updateMany).not.toHaveBeenCalled();
  });
});

describe('LeadsService and teams', () => {
  it("gives a person only numbers of their own team's category", async () => {
    const { service, prisma, tx } = createService();
    prisma.user.findMany.mockResolvedValue([{ id: 'user-tm' }]);

    // Not placed in a team: Acquisition, which never gets a player.
    await service.assign({ takeUnassigned: 50, userId: 'user-tm' }, lead);
    expect(tx.lead.findMany.mock.calls[0][0].where).toMatchObject({
      assignedToId: null,
      category: 'ACQUISITION',
    });

    // Placed in Conversion: players who have not deposited yet.
    prisma.employee.findMany.mockResolvedValue([
      { userId: 'user-tm', department: { name: 'Conversion' } },
    ]);
    await service.assign({ takeUnassigned: 50, userId: 'user-tm' }, lead);
    expect(tx.lead.findMany.mock.calls[1][0].where).toMatchObject({
      category: 'CONVERSION',
    });
  });

  it('still lets any number be moved back to the pool', async () => {
    const { service, tx } = createService();

    await service.assign({ leadIds: ['a'], userId: null }, lead);

    expect(tx.lead.findMany.mock.calls[0][0].where).not.toHaveProperty(
      'category',
    );
  });
});
