import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '@/types/auth-user.interface';
import { FinanceReportsService } from './reports.service';

const user: AuthUser = {
  userId: 'user-1',
  sessionId: 'session-1',
  organizationId: 'org-1',
  roles: ['FINANCE'],
  permissions: ['finance:report:read', 'finance:report:export'],
  requestId: 'request-1',
};

const money = (value: number) => new Prisma.Decimal(value);

function item(
  employeeNumber: string,
  firstName: string,
  department: { id: string; name: string } | null,
  gross: number,
  deductions: number,
) {
  return {
    currency: 'KES',
    baseSalary: money(gross),
    allowances: money(0),
    deductions: money(deductions),
    gross: money(gross),
    net: money(gross - deductions),
    employee: { employeeNumber, firstName, lastName: 'Otieno', department },
  };
}

const engineering = { id: 'dept-1', name: 'Engineering' };

function createService() {
  const run = {
    id: 'run-1',
    periodYear: 2026,
    periodMonth: 7,
    currency: 'KES',
    status: 'FINALIZED',
    items: [
      item('E-1', 'Ada', engineering, 1000, 100),
      item('E-2', 'Ben', engineering, 500, 0),
      item('E-3', '=HYPERLINK("http://evil")', null, 300, 0),
    ],
  };
  const prisma = {
    payrollRun: {
      findFirst: jest.fn().mockResolvedValue(run),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    salaryRecord: { groupBy: jest.fn().mockResolvedValue([]) },
    employee: { count: jest.fn().mockResolvedValueOnce(10).mockResolvedValueOnce(7) },
  };
  const audit = { log: jest.fn() };
  const service = new FinanceReportsService(prisma as never, audit as never);
  return { service, prisma, audit };
}

describe('FinanceReportsService', () => {
  it('counts only finalized and paid runs of the active organization', async () => {
    const { service, prisma } = createService();

    const result = await service.summary('org-1', 2026);

    expect(prisma.payrollRun.groupBy.mock.calls[0][0].where).toEqual({
      organizationId: 'org-1',
      periodYear: 2026,
      status: { in: ['FINALIZED', 'PAID'] },
    });
    expect(prisma.salaryRecord.groupBy.mock.calls[0][0].where).toMatchObject({
      organizationId: 'org-1',
      employee: { organizationId: 'org-1' },
    });
    expect(result.headcount).toEqual({ active: 10, withSalary: 7, withoutSalary: 3 });
  });

  it('groups a run by department', async () => {
    const { service } = createService();

    const result = await service.byDepartment('org-1', 'run-1');

    expect(
      result.departments.map((row) => ({
        name: row.departmentName,
        employees: row.employeeCount,
        gross: row.gross.toString(),
        net: row.net.toString(),
      })),
    ).toEqual([
      { name: 'Engineering', employees: 2, gross: '1500', net: '1400' },
      { name: 'No department', employees: 1, gross: '300', net: '300' },
    ]);
  });

  it('exports a CSV, neutralises formulas and records the export', async () => {
    const { service, prisma, audit } = createService();

    const result = await service.exportRun('run-1', user);
    const lines = result.csv.trimEnd().split('\r\n');

    expect(result.filename).toBe('payroll-2026-07-KES.csv');
    expect(lines).toHaveLength(4);
    expect(lines[1]).toBe(
      'E-1,Ada,Otieno,Engineering,KES,1000.00,0.00,100.00,1000.00,900.00',
    );
    expect(lines[3]).toContain(`"'=HYPERLINK(""http://evil"")"`);
    expect(prisma.payrollRun.findFirst.mock.calls[0][0].where).toEqual({
      id: 'run-1',
      organizationId: 'org-1',
    });
    expect(audit.log.mock.calls[0][0]).toMatchObject({
      organizationId: 'org-1',
      action: 'finance.report.exported',
      category: 'finance',
    });
  });

  it('reports a run from another organization as not found', async () => {
    const { service, prisma, audit } = createService();
    prisma.payrollRun.findFirst.mockResolvedValue(null);

    await expect(service.exportRun('run-9', user)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(audit.log).not.toHaveBeenCalled();
  });
});
