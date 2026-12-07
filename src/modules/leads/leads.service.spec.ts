import { BadRequestException } from '@nestjs/common';
import { LeadsService, TRACKING_WINDOW_DAYS } from './leads.service';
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
});

describe('LeadsService and registered numbers', () => {
  it('never hands a number that already plays to a telemarketer', async () => {
    const { service, prisma, tx } = createService();
    prisma.user.findMany.mockResolvedValue([{ id: 'user-tm' }]);

    await service.assign({ takeUnassigned: 50, userId: 'user-tm' }, lead);

    expect(tx.lead.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          assignedToId: null,
          registeredAt: null,
        }),
      }),
    );
  });

  it('still lets any number be moved back to the pool', async () => {
    const { service, tx } = createService();

    await service.assign({ leadIds: ['a'], userId: null }, lead);

    expect(tx.lead.findMany.mock.calls[0][0].where).not.toHaveProperty(
      'registeredAt',
    );
  });
});
