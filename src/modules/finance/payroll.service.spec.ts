import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '@/types/auth-user.interface';
import { PayrollService } from './payroll.service';

const user: AuthUser = {
  userId: 'user-1',
  sessionId: 'session-1',
  organizationId: 'org-1',
  roles: ['FINANCE'],
  permissions: ['payroll:read', 'payroll:run'],
  requestId: 'request-1',
};

const money = (value: number) => new Prisma.Decimal(value);

function salary(employeeId: string, base: number, allowances = 0, deductions = 0) {
  return {
    id: `salary-${employeeId}`,
    employeeId,
    baseSalary: money(base),
    allowances: money(allowances),
    deductions: money(deductions),
  };
}

function createService() {
  const prisma = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    $transaction: jest.fn(),
    employee: { count: jest.fn().mockResolvedValue(3) },
    salaryRecord: {
      findMany: jest
        .fn()
        .mockResolvedValue([salary('a', 1000, 200, 50), salary('b', 0.1, 0.2)]),
    },
    payrollRun: {
      findFirst: jest.fn().mockResolvedValue(null),
      findFirstOrThrow: jest.fn().mockResolvedValue({ id: 'run-1' }),
      create: jest.fn(({ data }) => Promise.resolve({ id: 'run-1', ...data })),
      update: jest.fn(({ data }) => Promise.resolve({ id: 'run-1', ...data })),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    payrollItem: {
      createMany: jest.fn().mockResolvedValue({ count: 2 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 2 }),
    },
  };
  prisma.$transaction.mockImplementation((run) => run(prisma));
  const audit = { log: jest.fn() };
  const service = new PayrollService(prisma as never, audit as never);
  return { service, prisma, audit };
}

const july = { year: 2026, month: 7, currency: 'KES' };

describe('PayrollService', () => {
  describe('create', () => {
    it('builds a draft with exact totals for the active organization', async () => {
      const { service, prisma } = createService();

      const result = await service.create(july, user);

      const run = prisma.payrollRun.create.mock.calls[0][0].data;
      expect(run).toMatchObject({
        organizationId: 'org-1',
        periodYear: 2026,
        periodMonth: 7,
        currency: 'KES',
        employeeCount: 2,
      });
      // 0.1 + 0.2 must be exactly 0.3, not 0.30000000000000004.
      expect(run.totalGross.toString()).toBe('1200.3');
      expect(run.totalDeductions.toString()).toBe('50');
      expect(run.totalNet.toString()).toBe('1150.3');

      const items = prisma.payrollItem.createMany.mock.calls[0][0].data;
      expect(items).toHaveLength(2);
      expect(items[0]).toMatchObject({
        organizationId: 'org-1',
        payrollRunId: 'run-1',
        employeeId: 'a',
      });
      expect(result.meta.employeesNotIncluded).toBe(1);
    });

    it('uses the salary in force on the last day of the month', async () => {
      const { service, prisma } = createService();

      await service.create({ ...july, month: 2 }, user);

      const where = prisma.salaryRecord.findMany.mock.calls[0][0].where;
      const lastDay = new Date('2026-02-28T00:00:00.000Z');
      expect(where).toMatchObject({
        organizationId: 'org-1',
        currency: 'KES',
        effectiveFrom: { lte: lastDay },
        employee: { organizationId: 'org-1', deletedAt: null },
      });
    });

    it('refuses a second live run for the same month and currency', async () => {
      const { service, prisma } = createService();
      prisma.payrollRun.findFirst.mockResolvedValue({ id: 'run-0' });

      await expect(service.create(july, user)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(prisma.payrollRun.create).not.toHaveBeenCalled();
    });

    it('refuses a run with nobody to pay', async () => {
      const { service, prisma } = createService();
      prisma.salaryRecord.findMany.mockResolvedValue([]);

      await expect(service.create(july, user)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(prisma.payrollRun.create).not.toHaveBeenCalled();
    });
  });

  describe('status changes', () => {
    it('finalizes only a draft in the active organization', async () => {
      const { service, prisma, audit } = createService();

      await service.finalize('run-1', user);

      expect(prisma.payrollRun.updateMany).toHaveBeenCalledWith({
        where: { id: 'run-1', organizationId: 'org-1', status: { in: ['DRAFT'] } },
        data: expect.objectContaining({
          status: 'FINALIZED',
          finalizedById: 'user-1',
        }),
      });
      expect(audit.log.mock.calls[0][0].action).toBe('payroll.finalized');
    });

    it('never cancels a paid run', async () => {
      const { service, prisma, audit } = createService();
      prisma.payrollRun.updateMany.mockResolvedValue({ count: 0 });
      prisma.payrollRun.findFirst.mockResolvedValue({ status: 'PAID' });

      await expect(service.cancel('run-1', user)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(prisma.payrollRun.updateMany.mock.calls[0][0].where.status).toEqual({
        in: ['DRAFT', 'FINALIZED'],
      });
      expect(audit.log).not.toHaveBeenCalled();
    });

    it('only marks a finalized run as paid', async () => {
      const { service, prisma } = createService();

      await service.markPaid('run-1', user);

      expect(prisma.payrollRun.updateMany.mock.calls[0][0].where.status).toEqual({
        in: ['FINALIZED'],
      });
    });

    it('reports a run from another organization as not found', async () => {
      const { service, prisma } = createService();
      prisma.payrollRun.updateMany.mockResolvedValue({ count: 0 });
      prisma.payrollRun.findFirst.mockResolvedValue(null);

      await expect(service.finalize('run-1', user)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('recalculate', () => {
    it('rebuilds the lines of a draft', async () => {
      const { service, prisma } = createService();
      prisma.payrollRun.findFirst.mockResolvedValue({
        id: 'run-1',
        status: 'DRAFT',
        periodYear: 2026,
        periodMonth: 7,
        currency: 'KES',
      });

      await service.recalculate('run-1', user);

      expect(prisma.payrollItem.deleteMany).toHaveBeenCalledWith({
        where: { payrollRunId: 'run-1' },
      });
      expect(prisma.payrollItem.createMany).toHaveBeenCalled();
      expect(prisma.payrollRun.update.mock.calls[0][0].data.employeeCount).toBe(2);
    });

    it('leaves a finalized run untouched', async () => {
      const { service, prisma } = createService();
      prisma.payrollRun.findFirst.mockResolvedValue({
        id: 'run-1',
        status: 'FINALIZED',
      });

      await expect(service.recalculate('run-1', user)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(prisma.payrollItem.deleteMany).not.toHaveBeenCalled();
    });
  });
});
