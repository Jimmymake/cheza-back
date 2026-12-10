import { BadRequestException } from '@nestjs/common';
import {
  LeadSchedule,
  LeadScheduleService,
  checkDates,
  isDue,
  nextHandOut,
  share,
} from './lead-schedule.service';

const schedule: LeadSchedule = {
  enabled: true,
  perPerson: 50,
  time: '08:00',
  // Friday the 4th and Monday the 7th of December 2026.
  dates: ['2026-12-04', '2026-12-07'],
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
  extraSettings: Record<string, unknown> = {},
) {
  const tx = {
    organization: {
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        // The schedule from before the teams is Acquisition's.
        settings: { leadSchedule: stored, other: 1, ...extraSettings },
      }),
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
      { id: 'user-a', status: 'ACTIVE', team: 'ACQUISITION' },
      { id: 'user-b', status: 'ACTIVE', team: 'ACQUISITION' },
      { id: 'user-off', status: 'SUSPENDED', team: 'ACQUISITION' },
      { id: 'user-conv', status: 'ACTIVE', team: 'CONVERSION' },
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
  it('gives each team only its own people and its own category of numbers', async () => {
    const { service, tx } = createService(
      schedule,
      200,
      [],
      // Conversion has its own schedule beside Acquisition's.
      { leadSchedules: { CONVERSION: schedule } },
    );

    const run = await service.handOut('org-1', fridayMorning, 'CONVERSION');

    expect(run).toMatchObject({ assigned: 50, people: 1 });
    expect(
      (tx.lead.findMany.mock.calls[0][0] as { where?: unknown }).where,
    ).toMatchObject({
      assignedToId: null,
      category: 'CONVERSION',
    });
    expect(tx.lead.updateMany.mock.calls[0][0].data).toMatchObject({
      assignedToId: 'user-conv',
    });
    // Saved under the team, leaving every other setting alone.
    const saved = tx.organization.update.mock.calls[0][0].data.settings;
    expect(saved.leadSchedules.CONVERSION.lastRun.assigned).toBe(50);
    expect(saved.other).toBe(1);
  });

  it('accepts only days of the current month that have not passed, never a Sunday', () => {
    const pick = (dates: string[], saved: string[] = []) =>
      checkDates(dates, saved, fridayMorning);

    // Today and later days, sorted, without repeats.
    expect(pick(['2026-12-15', '2026-12-04', '2026-12-15'])).toEqual([
      '2026-12-04',
      '2026-12-15',
    ]);
    // Thursday the 3rd has passed.
    expect(() => pick(['2026-12-03'])).toThrow(BadRequestException);
    // Sunday the 6th.
    expect(() => pick(['2026-12-06'])).toThrow(BadRequestException);
    // Another month, and a day that does not exist.
    expect(() => pick(['2027-01-05'])).toThrow(BadRequestException);
    expect(() => pick(['2026-12-32'])).toThrow(BadRequestException);
    // A passed day that was already saved stays: it is the record of that day.
    expect(pick(['2026-12-03', '2026-12-08'], ['2026-12-03'])).toEqual([
      '2026-12-03',
      '2026-12-08',
    ]);
  });

  it('ignores what older schedules stored: days of the week are no longer used', async () => {
    const { service } = createService(
      {
        ...schedule,
        dates: [4, 31] as never,
        days: [1, 2, 3],
        repeat: 'WEEK',
      } as never,
      10,
    );
    expect(await service.handOut('org-1', fridayMorning)).toBeNull();
  });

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
        metadata: { count: 50, scheduled: true, team: 'ACQUISITION' },
      }),
      tx,
    );
    // Other company settings are kept.
    expect(tx.organization.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          settings: expect.objectContaining({
            other: 1,
            // Saved under the team from now on.
            leadSchedules: {
              ACQUISITION: expect.objectContaining({ lastRun: run }),
            },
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

  it('does not use up the day when the pool is empty: it waits for numbers', async () => {
    const { service, tx } = createService(schedule, 0);

    expect(await service.handOut('org-1', fridayMorning)).toBeNull();

    const saved =
      tx.organization.update.mock.calls[0][0].data.settings.leadSchedules
        .ACQUISITION;
    // Not marked as run, so it is still owed when numbers arrive.
    expect(saved.lastRun).toBeNull();
    expect(saved.lastTry).toEqual(
      expect.objectContaining({ day: '2026-12-04', reason: 'NO_NUMBERS' }),
    );
    expect(isDue(saved, fridayMorning)).toBe(true);
  });

  it('waits for people when nobody is in the team', async () => {
    const { service, tx } = createService(schedule, 500, [], {
      leadSchedules: { RETENTION: schedule },
    });

    expect(
      await service.handOut('org-1', fridayMorning, 'RETENTION'),
    ).toBeNull();

    const saved =
      tx.organization.update.mock.calls[0][0].data.settings.leadSchedules
        .RETENTION;
    expect(saved.lastTry.reason).toBe('NO_PEOPLE');
    expect(tx.lead.updateMany).not.toHaveBeenCalled();
  });

  it('names the next hand-out: the first chosen day not yet done', () => {
    expect(nextHandOut(schedule, fridayMorning)).toEqual({
      day: '2026-12-04',
      time: '08:00',
    });
    const ran = {
      ...schedule,
      lastRun: {
        day: '2026-12-04',
        at: '',
        assigned: 1,
        people: 1,
        short: false,
      },
    };
    expect(nextHandOut(ran, fridayMorning)?.day).toBe('2026-12-07');
    expect(nextHandOut({ ...schedule, enabled: false }, fridayMorning)).toBe(
      null,
    );
  });
});
