import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '@/types/auth-user.interface';
import { SalariesService } from './salaries.service';

const user: AuthUser = {
  userId: 'user-1',
  sessionId: 'session-1',
  organizationId: 'org-1',
  roles: ['FINANCE'],
  permissions: ['salary:read', 'salary:manage'],
  requestId: 'request-1',
};

const money = (value: number) => new Prisma.Decimal(value);

function salaryRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: 'salary-1',
    organizationId: 'org-1',
    employeeId: 'employee-1',
    currency: 'KES',
    baseSalary: money(1000),
    allowances: money(200),
    deductions: money(50),
    effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
    effectiveTo: null,
    notes: null,
    ...overrides,
  };
}

function createService() {
  const prisma = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'employee-1' }]),
    $transaction: jest.fn(),
    employee: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
    salaryRecord: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn(({ data }) => Promise.resolve({ id: 'salary-2', ...data })),
      update: jest.fn(({ data }) => Promise.resolve(salaryRecord(data))),
    },
    payrollItem: { findFirst: jest.fn().mockResolvedValue(null) },
  };
  prisma.$transaction.mockImplementation((run) => run(prisma));
  const audit = { log: jest.fn() };
  const service = new SalariesService(prisma as never, audit as never);
  return { service, prisma, audit };
}

const newSalary = {
  employeeId: 'employee-1',
  currency: 'KES',
  baseSalary: 1500,
  allowances: 100,
  deductions: 25.5,
  effectiveFrom: '2026-07-01',
};

describe('SalariesService', () => {
  describe('listEmployees', () => {
    it('only reads employees and salaries of the active organization', async () => {
      const { service, prisma } = createService();

      await service.listEmployees({}, user);

      const args = prisma.employee.findMany.mock.calls[0][0];
      expect(args.where).toMatchObject({ organizationId: 'org-1', deletedAt: null });
      expect(args.select.salaryRecords.where).toMatchObject({
        organizationId: 'org-1',
      });
      // Contact details stay behind employee:read.
      expect(args.select).not.toHaveProperty('email');
      expect(args.select).not.toHaveProperty('phone');
    });

    it('returns null for employees without a current salary', async () => {
      const { service, prisma } = createService();
      prisma.employee.findMany.mockResolvedValue([
        { id: 'employee-1', firstName: 'Ada', salaryRecords: [salaryRecord()] },
        { id: 'employee-2', firstName: 'Ben', salaryRecords: [] },
      ]);

      const result = await service.listEmployees({}, user);

      expect(result.data[0].currentSalary?.gross.toString()).toBe('1200');
      expect(result.data[0].currentSalary?.net.toString()).toBe('1150');
      expect(result.data[1].currentSalary).toBeNull();
    });

    it('records the view in the audit log without any amounts', async () => {
      const { service, prisma, audit } = createService();
      prisma.employee.findMany.mockResolvedValue([
        { id: 'employee-1', firstName: 'Ada', salaryRecords: [salaryRecord()] },
      ]);

      await service.listEmployees({}, user);

      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: 'org-1',
          actorId: 'user-1',
          action: 'salary.viewed',
          metadata: { bulk: true, results: 1, page: 1 },
        }),
      );
    });
  });

  describe('history', () => {
    it('is scoped to the active organization and audited', async () => {
      const { service, prisma, audit } = createService();
      prisma.employee.findFirst.mockResolvedValue({ id: 'employee-1' });

      await service.history('employee-1', user);

      expect(prisma.employee.findFirst.mock.calls[0][0].where).toEqual({
        id: 'employee-1',
        organizationId: 'org-1',
        deletedAt: null,
      });
      expect(prisma.salaryRecord.findMany.mock.calls[0][0].where).toEqual({
        organizationId: 'org-1',
        employeeId: 'employee-1',
      });
      expect(audit.log.mock.calls[0][0]).toMatchObject({
        action: 'salary.viewed',
        targetType: 'employee',
        targetId: 'employee-1',
      });
    });

    it('does not audit a view that found nothing', async () => {
      const { service, prisma, audit } = createService();
      prisma.employee.findFirst.mockResolvedValue(null);

      await expect(service.history('employee-9', user)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(audit.log).not.toHaveBeenCalled();
    });
  });

  describe('create', () => {
    it('stores exact amounts for the active organization', async () => {
      const { service, prisma } = createService();

      const result = await service.create(newSalary, user);

      const data = prisma.salaryRecord.create.mock.calls[0][0].data;
      expect(data.organizationId).toBe('org-1');
      expect(data.deductions.toString()).toBe('25.5');
      expect(data.effectiveFrom.toISOString()).toBe('2026-07-01T00:00:00.000Z');
      expect(result.gross.toString()).toBe('1600');
      expect(result.net.toString()).toBe('1574.5');
    });

    it('closes the previous salary the day before the new one starts', async () => {
      const { service, prisma } = createService();
      prisma.salaryRecord.findFirst.mockResolvedValue(salaryRecord());

      await service.create(newSalary, user);

      expect(prisma.salaryRecord.update).toHaveBeenCalledWith({
        where: { id: 'salary-1' },
        data: {
          effectiveTo: new Date('2026-06-30T00:00:00.000Z'),
          updatedById: 'user-1',
        },
      });
    });

    it('rejects a start date that is not after the latest salary', async () => {
      const { service, prisma } = createService();
      prisma.salaryRecord.findFirst.mockResolvedValue(
        salaryRecord({ effectiveFrom: new Date('2026-07-01T00:00:00.000Z') }),
      );

      await expect(service.create(newSalary, user)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(prisma.salaryRecord.create).not.toHaveBeenCalled();
    });

    it('rejects an employee from another organization', async () => {
      const { service, prisma } = createService();
      prisma.$queryRaw.mockResolvedValue([]);

      await expect(service.create(newSalary, user)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.salaryRecord.create).not.toHaveBeenCalled();
    });

    it('rejects deductions larger than gross pay', async () => {
      const { service } = createService();

      await expect(
        service.create({ ...newSalary, deductions: 1600.01 }, user),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects an impossible calendar date', async () => {
      const { service } = createService();

      await expect(
        service.create({ ...newSalary, effectiveFrom: '2026-02-30' }, user),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('keeps salary amounts out of the audit log', async () => {
      const { service, audit } = createService();

      await service.create(newSalary, user);

      const entry = audit.log.mock.calls[0][0];
      expect(entry).toMatchObject({
        organizationId: 'org-1',
        action: 'salary.created',
        category: 'salary',
      });
      expect(JSON.stringify(entry)).not.toMatch(/1500|25\.5/);
    });
  });

  describe('update', () => {
    it('only finds the record inside the active organization', async () => {
      const { service, prisma } = createService();

      await expect(
        service.update('salary-1', { baseSalary: 2000 }, user),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.salaryRecord.findFirst).toHaveBeenCalledWith({
        where: { id: 'salary-1', organizationId: 'org-1' },
      });
    });

    it('locks records used in a finalized payroll run', async () => {
      const { service, prisma } = createService();
      prisma.salaryRecord.findFirst.mockResolvedValue(salaryRecord());
      prisma.payrollItem.findFirst.mockResolvedValue({ id: 'item-1' });

      await expect(
        service.update('salary-1', { baseSalary: 2000 }, user),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.salaryRecord.update).not.toHaveBeenCalled();
    });

    it('checks deductions against the merged amounts', async () => {
      const { service, prisma } = createService();
      prisma.salaryRecord.findFirst.mockResolvedValue(salaryRecord());

      await expect(
        service.update('salary-1', { deductions: 1200.01 }, user),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects an empty change', async () => {
      const { service } = createService();

      await expect(service.update('salary-1', {}, user)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });
});
