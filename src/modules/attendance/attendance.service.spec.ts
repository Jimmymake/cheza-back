import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { AttendanceService } from './attendance.service';
import {
  DEFAULT_ATTENDANCE,
  attendanceSettingsOf,
  ipAllowed,
  statusFor,
  validOfficeAddress,
  workDay,
} from './attendance-rules';
import { AuthUser } from '@/types/auth-user.interface';

const worker: AuthUser = {
  userId: 'user-a',
  sessionId: 'session-1',
  organizationId: 'org-1',
  roles: ['TELEMARKETER'],
  permissions: [],
  requestId: 'request-1',
};
const lead: AuthUser = {
  ...worker,
  userId: 'user-lead',
  roles: ['TELEMARKETER_LEAD'],
  permissions: ['attendance:read', 'attendance:manage'],
};
const finance: AuthUser = {
  ...worker,
  userId: 'user-fin',
  roles: ['FINANCE'],
  permissions: ['attendance:read', 'attendance:read:all'],
};
/** 08:05 in Nairobi on 1 December 2026. */
const morning = new Date('2026-12-01T05:05:00Z');
const OFFICE = '41.90.1.2';

function createService(
  options: {
    officeIps?: string[];
    shift?: 'DAY' | 'NIGHT';
    open?: object | null;
    today?: object | null;
    mail?: boolean;
  } = {},
) {
  const tx = {
    attendance: { upsert: jest.fn().mockResolvedValue({}) },
    organization: {
      findUniqueOrThrow: jest.fn().mockResolvedValue({ settings: {} }),
      update: jest.fn().mockResolvedValue({}),
    },
  };
  const prisma = {
    employee: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue({
        id: 'emp-a',
        shift: options.shift ?? 'DAY',
        departmentId: 'dep-tm',
      }),
      update: jest.fn().mockResolvedValue({}),
    },
    organization: {
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        settings: { attendance: { officeIps: options.officeIps ?? [] } },
      }),
    },
    user: {
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue({ email: 'amina@example.com', firstName: 'Amina' }),
    },
    attendance: {
      findFirst: jest.fn().mockResolvedValue(options.open ?? null),
      findUnique: jest.fn().mockResolvedValue(options.today ?? null),
      findMany: jest.fn().mockResolvedValue([]),
      upsert: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
    },
    $queryRaw: jest.fn().mockResolvedValue([]),
    $transaction: jest.fn(async (run: (client: typeof tx) => unknown) =>
      run(tx),
    ),
  };
  const audit = { log: jest.fn().mockResolvedValue(undefined) };
  const codes = {
    required: jest.fn().mockReturnValue(options.mail ?? true),
    send: jest
      .fn()
      .mockResolvedValue({ sentTo: 'a•••@example.com', expiresInSeconds: 600 }),
    verify: jest.fn().mockResolvedValue(undefined),
  };
  const offices = {
    refused: jest.fn().mockResolvedValue(undefined),
    pending: jest.fn().mockResolvedValue([]),
    clear: jest.fn().mockResolvedValue(undefined),
  };
  const service = new AttendanceService(
    prisma as never,
    audit as never,
    codes as never,
    offices as never,
  );
  return { service, prisma, tx, audit, codes, offices };
}

describe('attendance rules', () => {
  it('counts a check-in as late only after the start plus the grace', () => {
    const at = (time: string) => new Date(`2026-12-01T${time}:00Z`);
    // Day shift starts 08:00 Nairobi (05:00 UTC), with 15 minutes of grace.
    expect(
      statusFor(at('05:15'), '2026-12-01', 'DAY', DEFAULT_ATTENDANCE),
    ).toBe('PRESENT');
    expect(
      statusFor(at('05:16'), '2026-12-01', 'DAY', DEFAULT_ATTENDANCE),
    ).toBe('LATE');
    // Night shift starts 20:00 Nairobi (17:00 UTC).
    expect(
      statusFor(at('16:50'), '2026-12-01', 'NIGHT', DEFAULT_ATTENDANCE),
    ).toBe('PRESENT');
  });

  it('keeps a night shift on the day it started, even after midnight', () => {
    // 19:50 Nairobi on the 1st.
    expect(workDay(new Date('2026-12-01T16:50:00Z'), 'NIGHT')).toBe(
      '2026-12-01',
    );
    // 00:30 Nairobi on the 2nd: still the shift of the 1st.
    expect(workDay(new Date('2026-12-01T21:30:00Z'), 'NIGHT')).toBe(
      '2026-12-01',
    );
    // The same moment for someone on days is the 2nd.
    expect(workDay(new Date('2026-12-01T21:30:00Z'), 'DAY')).toBe('2026-12-02');
  });

  it('knows the office by its address or its range', () => {
    expect(ipAllowed('41.90.1.2', ['41.90.1.2'])).toBe(true);
    // The way a server reports an IPv4 caller.
    expect(ipAllowed('::ffff:41.90.1.2', ['41.90.1.2'])).toBe(true);
    expect(ipAllowed('41.90.1.3', ['41.90.1.2'])).toBe(false);
    expect(ipAllowed('10.0.0.77', ['10.0.0.0/24'])).toBe(true);
    expect(ipAllowed('10.0.1.77', ['10.0.0.0/24'])).toBe(false);
    expect(ipAllowed(null, ['41.90.1.2'])).toBe(false);

    expect(validOfficeAddress('41.90.1.2')).toBe(true);
    expect(validOfficeAddress('10.0.0.0/24')).toBe(true);
    expect(validOfficeAddress('office')).toBe(false);
    expect(validOfficeAddress('10.0.0.0/40')).toBe(false);
  });

  it('falls back to the usual shift times when nothing is saved', () => {
    expect(attendanceSettingsOf(null)).toEqual(DEFAULT_ATTENDANCE);
    expect(
      attendanceSettingsOf({
        attendance: { shifts: { DAY: { start: '07:30' } }, graceMinutes: 5 },
      }),
    ).toEqual({
      shifts: {
        DAY: { start: '07:30', end: '17:00' },
        NIGHT: DEFAULT_ATTENDANCE.shifts.NIGHT,
      },
      graceMinutes: 5,
      officeIps: [],
    });
  });
});

describe('AttendanceService', () => {
  it('checks a person in with the code from their email', async () => {
    const { service, prisma, codes, audit } = createService();

    expect(await service.requestCode('IN', worker, OFFICE)).toEqual({
      sentTo: 'a•••@example.com',
      expiresInSeconds: 600,
    });
    await service.check('IN', '123456', worker, OFFICE, morning);

    expect(codes.verify).toHaveBeenCalledWith('user-a', 'IN', '123456');
    expect(prisma.attendance.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          employeeId: 'emp-a',
          date: new Date('2026-12-01T00:00:00Z'),
          status: 'PRESENT',
          shift: 'DAY',
          checkInAt: morning,
          checkInIp: OFFICE,
        }),
      }),
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'attendance.checked_in' }),
    );
  });

  it('marks a check-in after the grace as late', async () => {
    const { service, prisma } = createService();
    await service.check(
      'IN',
      '123456',
      worker,
      OFFICE,
      new Date('2026-12-01T06:00:00Z'),
    );
    expect(prisma.attendance.upsert.mock.calls[0][0].create.status).toBe(
      'LATE',
    );
  });

  it('asks everyone for the code, and refuses without it', async () => {
    const { service, prisma } = createService();
    await expect(
      service.check('IN', undefined, worker, OFFICE, morning),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.attendance.upsert).not.toHaveBeenCalled();
  });

  it('lets only people at the office check in, unless they may do it anywhere', async () => {
    const { service, codes } = createService({ officeIps: [OFFICE] });

    await expect(
      service.requestCode('IN', worker, '197.1.1.1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(codes.send).not.toHaveBeenCalled();
    expect((await service.me(worker, '197.1.1.1', morning)).allowedHere).toBe(
      false,
    );

    // At the office, or with the permission, it goes through.
    await service.requestCode('IN', worker, OFFICE);
    await service.requestCode(
      'IN',
      { ...worker, permissions: ['attendance:anywhere'] },
      '197.1.1.1',
    );
    expect(codes.send).toHaveBeenCalledTimes(2);
  });

  it('notes who was turned away from which address, and lets the Super Admin allow it', async () => {
    const { service, offices, tx } = createService({ officeIps: [OFFICE] });

    await service.me(worker, '::ffff:197.1.1.1', morning);
    expect(offices.refused).toHaveBeenCalledWith(
      'org-1',
      'user-a',
      '197.1.1.1',
    );
    // Someone at the office, or allowed anywhere, is not counted.
    await service.me(worker, OFFICE, morning);
    expect(offices.refused).toHaveBeenCalledTimes(1);

    const dto = { address: '197.1.1.1', allow: true };
    await expect(service.decideAddress(dto, lead)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    tx.organization.findUniqueOrThrow.mockResolvedValue({
      settings: { attendance: { officeIps: [OFFICE] } },
    });
    await service.decideAddress(dto, { ...lead, roles: ['SUPER_ADMIN'] });
    expect(
      tx.organization.update.mock.calls[0][0].data.settings.attendance
        .officeIps,
    ).toEqual([OFFICE, '197.1.1.1']);
    expect(offices.clear).toHaveBeenCalledWith('org-1', '197.1.1.1');
  });

  it('refuses a second check-in for the same day', async () => {
    const { service } = createService({ today: { checkInAt: morning } });
    await expect(
      service.check('IN', '123456', worker, OFFICE, morning),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('closes the open check-in on check-out, also the morning after a night shift', async () => {
    const open = {
      id: 'att-1',
      date: new Date('2026-12-01T00:00:00Z'),
      checkInAt: new Date('2026-12-01T17:00:00Z'),
      checkOutAt: null,
      status: 'PRESENT',
    };
    const { service, prisma } = createService({ shift: 'NIGHT', open });
    const nextMorning = new Date('2026-12-02T02:00:00Z');

    await service.check('OUT', '123456', worker, OFFICE, nextMorning);

    expect(prisma.attendance.update).toHaveBeenCalledWith({
      where: { id: 'att-1' },
      data: { checkOutAt: nextMorning, checkOutIp: OFFICE },
    });
  });

  it('has nothing to check out of when nobody checked in', async () => {
    const { service, prisma } = createService();
    await expect(
      service.check('OUT', '123456', worker, OFFICE, morning),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.attendance.update).not.toHaveBeenCalled();
  });

  it('tells the person what to do next', async () => {
    expect(
      (await createService().service.me(worker, OFFICE, morning)).next,
    ).toBe('CHECK_IN');
    const open = { id: 'att-1', date: new Date(), checkInAt: morning };
    expect(
      (await createService({ open }).service.me(worker, OFFICE, morning)).next,
    ).toBe('CHECK_OUT');
    const done = { date: new Date(), checkInAt: morning, checkOutAt: morning };
    expect(
      (await createService({ today: done }).service.me(worker, OFFICE, morning))
        .next,
    ).toBe('DONE');
  });

  it('lets a supervisor add a forgotten check-out, and records that it was corrected', async () => {
    const { service, tx, audit } = createService({
      today: {
        status: 'PRESENT',
        shift: 'DAY',
        checkInAt: morning,
        checkOutAt: null,
        note: null,
      },
    });

    await service.correct(
      { employeeId: 'emp-a', date: '2026-12-01', checkOut: '17:30' },
      lead,
    );

    const saved = tx.attendance.upsert.mock.calls[0][0].update;
    expect(saved).toEqual(
      expect.objectContaining({
        status: 'PRESENT',
        checkInAt: morning,
        // 17:30 in Nairobi.
        checkOutAt: new Date('2026-12-01T14:30:00Z'),
        correctedById: 'user-lead',
      }),
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'attendance.corrected' }),
      tx,
    );
  });

  it('takes a night check-out at or before the check-in as the next morning', async () => {
    const { service, tx } = createService({ shift: 'NIGHT' });
    await service.correct(
      {
        employeeId: 'emp-a',
        date: '2026-12-01',
        checkIn: '20:00',
        checkOut: '05:00',
      },
      lead,
    );
    const saved = tx.attendance.upsert.mock.calls[0][0].update;
    expect(saved.checkInAt).toEqual(new Date('2026-12-01T17:00:00Z'));
    expect(saved.checkOutAt).toEqual(new Date('2026-12-02T02:00:00Z'));
  });

  it('refuses to correct someone outside the supervisor’s departments', async () => {
    const { service, prisma, tx } = createService();
    // Their own record is found; the person to correct is not in scope.
    prisma.employee.findFirst
      .mockResolvedValueOnce({ departmentId: 'dep-tm' })
      .mockResolvedValueOnce(null);
    await expect(
      service.correct(
        { employeeId: 'emp-x', date: '2026-12-01', checkOut: '17:00' },
        lead,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.attendance.upsert).not.toHaveBeenCalled();
  });

  it('shows a supervisor their own department and its teams, and finance everyone', async () => {
    const { service, prisma } = createService();

    await service.register('2026-12-01', lead);
    expect(prisma.employee.findMany.mock.calls[0][0].where).toEqual(
      expect.objectContaining({
        organizationId: 'org-1',
        OR: [
          { departmentId: 'dep-tm' },
          { department: { parentId: 'dep-tm' } },
        ],
      }),
    );

    await service.register('2026-12-01', finance);
    expect(prisma.employee.findMany.mock.calls[1][0].where.OR).toBeUndefined();
  });

  it('counts a past day without a check-in as absent, and gives the hours worked', async () => {
    const { service, prisma } = createService();
    const base = {
      firstName: 'Amina',
      lastName: 'Otieno',
      employeeNumber: 'E1',
      shift: 'DAY',
      employmentStatus: 'ACTIVE',
      department: { id: 'dep-tm', name: 'Telemarketers' },
      designation: { name: 'Telemarketer' },
    };
    prisma.employee.findMany.mockResolvedValue([
      {
        ...base,
        id: 'emp-a',
        attendance: [
          {
            status: 'PRESENT',
            note: null,
            shift: 'DAY',
            checkInAt: new Date('2026-12-01T05:00:00Z'),
            checkOutAt: new Date('2026-12-01T14:00:00Z'),
            correctedAt: null,
            updatedAt: new Date(),
          },
        ],
      },
      { ...base, id: 'emp-b', attendance: [] },
      { ...base, id: 'emp-c', employmentStatus: 'ON_LEAVE', attendance: [] },
    ]);
    // Calls, then credits, made while checked in.
    prisma.$queryRaw
      .mockResolvedValueOnce([{ employeeId: 'emp-a', calls: 40, numbers: 35 }])
      .mockResolvedValueOnce([
        { employeeId: 'emp-a', registered: 2, deposited: 1, amount: '1500' },
      ]);

    const result = await service.register('2026-12-01', finance);

    expect(result.counts).toEqual({
      PRESENT: 1,
      LATE: 0,
      ABSENT: 1,
      ON_LEAVE: 1,
    });
    expect(result.people[0]).toEqual(
      expect.objectContaining({
        minutes: 540,
        work: {
          calls: 40,
          numbers: 35,
          registered: 2,
          deposited: 1,
          depositAmount: '1500.00',
        },
      }),
    );
    expect(result.people[1]).toEqual(
      expect.objectContaining({ status: 'ABSENT', minutes: null, work: null }),
    );
  });

  it('lets only the Super Admin change the shift times and office addresses', async () => {
    const { service, tx } = createService();
    const dto = {
      dayStart: '08:00',
      dayEnd: '17:00',
      nightStart: '20:00',
      nightEnd: '05:00',
      graceMinutes: 10,
      officeIps: [OFFICE, OFFICE],
    };
    await expect(service.updateSettings(dto, lead)).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    await service.updateSettings(dto, { ...lead, roles: ['SUPER_ADMIN'] });
    expect(tx.organization.update.mock.calls[0][0].data.settings).toEqual({
      attendance: {
        shifts: {
          DAY: { start: '08:00', end: '17:00' },
          NIGHT: { start: '20:00', end: '05:00' },
        },
        graceMinutes: 10,
        officeIps: [OFFICE],
      },
    });
  });

  it('refuses a day that has not come yet', async () => {
    const { service } = createService();
    await expect(service.register('2999-01-01', lead)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
