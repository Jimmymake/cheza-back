import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { AttendanceService, today } from './attendance.service';
import { AuthUser } from '@/types/auth-user.interface';

const lead: AuthUser = {
  userId: 'user-lead',
  sessionId: 'session-1',
  organizationId: 'org-1',
  roles: ['TELEMARKETER_LEAD'],
  permissions: ['attendance:read', 'attendance:manage'],
  requestId: 'request-1',
};
const finance: AuthUser = {
  ...lead,
  userId: 'user-fin',
  roles: ['FINANCE'],
  permissions: ['attendance:read', 'attendance:read:all'],
};
const person = (id: string, status?: string) => ({
  id,
  firstName: 'Amina',
  lastName: 'Otieno',
  employeeNumber: 'E1',
  department: { id: 'dep-tm', name: 'Telemarketers' },
  designation: { name: 'Telemarketer' },
  attendance: status ? [{ status, note: null, updatedAt: new Date() }] : [],
});

function createService() {
  const tx = { attendance: { upsert: jest.fn().mockResolvedValue({}) } };
  const prisma = {
    employee: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue({ departmentId: 'dep-tm' }),
    },
    attendance: { groupBy: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn(async (run: (client: typeof tx) => unknown) =>
      run(tx),
    ),
  };
  const audit = { log: jest.fn().mockResolvedValue(undefined) };
  const service = new AttendanceService(prisma as never, audit as never);
  return { service, prisma, tx, audit };
}

describe('AttendanceService', () => {
  it('shows a supervisor only their own department', async () => {
    const { service, prisma } = createService();

    await service.register('2026-12-01', lead);

    expect(prisma.employee.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          organizationId: 'org-1',
          // Their department and the teams inside it.
          OR: [
            { departmentId: 'dep-tm' },
            { department: { parentId: 'dep-tm' } },
          ],
          deletedAt: null,
        }),
      }),
    );
  });

  it('shows everyone to a person allowed to see every department', async () => {
    const { service, prisma } = createService();

    await service.register('2026-12-01', finance);

    expect(prisma.employee.findMany.mock.calls[0][0].where).not.toHaveProperty(
      'departmentId',
    );
    expect(prisma.employee.findFirst).not.toHaveBeenCalled();
  });

  it('counts the marks and the people not marked yet', async () => {
    const { service, prisma } = createService();
    prisma.employee.findMany.mockResolvedValue([
      person('e1', 'PRESENT'),
      person('e2', 'LATE'),
      person('e3'),
    ]);

    const result = await service.register('2026-12-01', lead);

    expect(result).toEqual(
      expect.objectContaining({
        total: 3,
        marked: 2,
        notMarked: 1,
        canMark: true,
        counts: { PRESENT: 1, LATE: 1, ABSENT: 0, ON_LEAVE: 0 },
      }),
    );
  });

  it('saves marks, replacing an earlier one, with one audit entry', async () => {
    const { service, prisma, tx, audit } = createService();
    // First the scope check, then the register that is sent back.
    prisma.employee.findMany.mockResolvedValueOnce([{ id: 'e1' }, { id: 'e2' }]);

    await service.mark(
      {
        date: '2026-12-01',
        entries: [
          { employeeId: 'e1', status: 'PRESENT' },
          { employeeId: 'e2', status: 'ABSENT', note: ' sick ' },
        ],
      },
      lead,
    );

    expect(tx.attendance.upsert).toHaveBeenCalledTimes(2);
    expect(tx.attendance.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: { status: 'ABSENT', note: 'sick', markedById: 'user-lead' },
      }),
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'attendance.marked',
        metadata: { people: 2, PRESENT: 1, LATE: 0, ABSENT: 1, ON_LEAVE: 0 },
      }),
      tx,
    );
  });

  it("refuses to mark someone outside the supervisor's department", async () => {
    const { service, prisma, tx } = createService();
    prisma.employee.findMany.mockResolvedValue([{ id: 'e1' }]);

    await expect(
      service.mark(
        {
          date: '2026-12-01',
          entries: [
            { employeeId: 'e1', status: 'PRESENT' },
            { employeeId: 'e-other', status: 'PRESENT' },
          ],
        },
        lead,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.attendance.upsert).not.toHaveBeenCalled();
  });

  it('refuses a day that has not come yet', async () => {
    const { service } = createService();
    const tomorrow = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);

    await expect(service.register(tomorrow, lead)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it("adds up each person's days in the monthly summary", async () => {
    const { service, prisma } = createService();
    prisma.employee.findMany.mockResolvedValue([person('e1')]);
    prisma.attendance.groupBy.mockResolvedValue([
      { employeeId: 'e1', status: 'PRESENT', _count: { _all: 18 } },
      { employeeId: 'e1', status: 'LATE', _count: { _all: 2 } },
    ]);

    const result = await service.summary('2026-11-01', '2026-11-30', lead);

    expect(result.people[0]).toEqual(
      expect.objectContaining({
        PRESENT: 18,
        LATE: 2,
        ABSENT: 0,
        daysMarked: 20,
      }),
    );
    expect(result.totals.PRESENT).toBe(18);
  });

  it('counts the day in Nairobi time', () => {
    expect(today(new Date('2026-12-07T22:30:00Z'))).toBe('2026-12-08');
  });
});
