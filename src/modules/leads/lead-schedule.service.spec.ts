import {
  LeadSchedule,
  LeadScheduleService,
  isDue,
  share,
} from './lead-schedule.service';

const schedule: LeadSchedule = {
  enabled: true,
  perPerson: 50,
  time: '08:00',
  days: [1, 2, 3, 4, 5],
  mode: 'ADD',
  updatedById: 'user-lead',
  lastRun: null,
};
// Friday 4 Dec 2026, 09:00 in Nairobi.
const fridayMorning = new Date('2026-12-04T06:00:00Z');

function createService(
  stored: LeadSchedule,
  pool: number,
  waiting: unknown[] = [],
) {
  const tx = {
    organization: {
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue({ settings: { leadSchedule: stored, other: 1 } }),
      update: jest.fn().mockResolvedValue({}),
    },
    lead: {
      groupBy: jest.fn().mockResolvedValue(waiting),
      findMany: jest.fn(async ({ take }: { take: number }) =>
        Array.from({ length: Math.min(take, pool) }, (_, index) => ({
          id: `lead-${index}`,
        })),
      ),
      updateMany: jest.fn().mockResolvedValue({}),
    },
    leadAssignment: { createMany: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    $transaction: jest.fn(async (run: (client: typeof tx) => unknown) =>
      run(tx),
    ),
  };
  const audit = { log: jest.fn().mockResolvedValue(undefined) };
  const leads = {
    telemarketers: jest.fn().mockResolvedValue([
      { id: 'user-a', status: 'ACTIVE' },
      { id: 'user-b', status: 'ACTIVE' },
      { id: 'user-off', status: 'SUSPENDED' },
    ]),
  };
  const service = new LeadScheduleService(
    prisma as never,
    {} as never,
    audit as never,
    leads as never,
  );
  return { service, tx, audit };
}

describe('daily hand-out', () => {
  it('is due on a chosen day once the time has passed, and only once a day', () => {
    expect(isDue(schedule, fridayMorning)).toBe(true);
    // 07:30 in Nairobi.
    expect(isDue(schedule, new Date('2026-12-04T04:30:00Z'))).toBe(false);
    // Saturday is not a chosen day.
    expect(isDue(schedule, new Date('2026-12-05T06:00:00Z'))).toBe(false);
    expect(isDue({ ...schedule, enabled: false }, fridayMorning)).toBe(false);
    expect(
      isDue(
        {
          ...schedule,
          lastRun: {
            day: '2026-12-04',
            at: '',
            assigned: 0,
            people: 0,
            short: false,
          },
        },
        fridayMorning,
      ),
    ).toBe(false);
  });

  it('shares a short pool evenly', () => {
    expect(share([50, 50], 200)).toEqual([50, 50]);
    expect(share([50, 50, 50], 10)).toEqual([4, 3, 3]);
    expect(share([0, 5], 3)).toEqual([0, 3]);
  });

  it('gives every active telemarketer their numbers and remembers the run', async () => {
    const { service, tx, audit } = createService(schedule, 1000);

    const run = await service.handOut('org-1', fridayMorning);

    expect(run).toEqual(
      expect.objectContaining({
        day: '2026-12-04',
        assigned: 100,
        people: 2,
        short: false,
      }),
    );
    expect(tx.lead.updateMany).toHaveBeenCalledTimes(2);
    expect(tx.lead.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ assignedToId: 'user-a' }),
      }),
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'lead.assigned',
        actorId: 'user-lead',
        metadata: { count: 50, scheduled: true },
      }),
      tx,
    );
    // Other company settings are kept.
    expect(tx.organization.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          settings: expect.objectContaining({
            other: 1,
            leadSchedule: expect.objectContaining({ lastRun: run }),
          }),
        },
      }),
    );
  });

  it('only fills people back up when set to top up', async () => {
    const { service, tx } = createService(
      { ...schedule, mode: 'TOP_UP' },
      1000,
      [
        { assignedToId: 'user-a', _count: { _all: 45 } },
        { assignedToId: 'user-b', _count: { _all: 80 } },
      ],
    );

    const run = await service.handOut('org-1', fridayMorning);

    expect(run).toEqual(expect.objectContaining({ assigned: 5, people: 1 }));
    expect(tx.lead.updateMany).toHaveBeenCalledTimes(1);
  });

  it('says so when the pool runs out, and does nothing twice in a day', async () => {
    const short = createService(schedule, 30);
    expect(await short.service.handOut('org-1', fridayMorning)).toEqual(
      expect.objectContaining({ assigned: 30, people: 2, short: true }),
    );

    const done = createService(
      {
        ...schedule,
        lastRun: {
          day: '2026-12-04',
          at: '',
          assigned: 100,
          people: 2,
          short: false,
        },
      },
      1000,
    );
    expect(await done.service.handOut('org-1', fridayMorning)).toBeNull();
    expect(done.tx.lead.updateMany).not.toHaveBeenCalled();
  });
});
