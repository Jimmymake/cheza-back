import { Injectable, NotFoundException } from '@nestjs/common';
import { EmploymentStatus, PayrollRunStatus, Prisma } from '@prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { AuditService } from '@/modules/audit/audit.service';
import { AuthUser } from '@/types/auth-user.interface';
import { EMPLOYEE_SUMMARY, ZERO, effectiveOn, todayUtc } from './finance.util';

/** Runs whose amounts are final and therefore count in reports. */
const REPORTED_STATUSES = [PayrollRunStatus.FINALIZED, PayrollRunStatus.PAID];

/** Stops spreadsheet apps from running a cell as a formula. */
function csvCell(value: string | number): string {
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

@Injectable()
export class FinanceReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Yearly overview: payroll paid out per month, what the current salaries
   * cost per month, and how many employees still have no salary set.
   */
  async summary(organizationId: string, year?: number) {
    const reportYear = year ?? new Date().getUTCFullYear();
    const working: Prisma.EmployeeWhereInput = {
      organizationId,
      deletedAt: null,
      employmentStatus: { not: EmploymentStatus.TERMINATED },
    };
    const currentSalary: Prisma.SalaryRecordWhereInput = {
      organizationId,
      ...effectiveOn(todayUtc()),
    };

    const [payroll, salaries, activeEmployees, withSalary] = await Promise.all([
      this.prisma.payrollRun.groupBy({
        by: ['periodMonth', 'currency'],
        where: {
          organizationId,
          periodYear: reportYear,
          status: { in: REPORTED_STATUSES },
        },
        _sum: {
          employeeCount: true,
          totalGross: true,
          totalDeductions: true,
          totalNet: true,
        },
        orderBy: [{ periodMonth: 'asc' }, { currency: 'asc' }],
      }),
      this.prisma.salaryRecord.groupBy({
        by: ['currency'],
        where: { ...currentSalary, employee: working },
        _sum: { baseSalary: true, allowances: true, deductions: true },
        _count: { _all: true },
        orderBy: { currency: 'asc' },
      }),
      this.prisma.employee.count({ where: working }),
      this.prisma.employee.count({
        where: { ...working, salaryRecords: { some: currentSalary } },
      }),
    ]);

    return {
      organizationId,
      year: reportYear,
      payrollByMonth: payroll.map((row) => ({
        month: row.periodMonth,
        currency: row.currency,
        employeeCount: row._sum.employeeCount ?? 0,
        totalGross: row._sum.totalGross ?? ZERO,
        totalDeductions: row._sum.totalDeductions ?? ZERO,
        totalNet: row._sum.totalNet ?? ZERO,
      })),
      currentMonthlyCost: salaries.map((row) => {
        const baseSalary = row._sum.baseSalary ?? ZERO;
        const allowances = row._sum.allowances ?? ZERO;
        const deductions = row._sum.deductions ?? ZERO;
        const gross = baseSalary.plus(allowances);
        return {
          currency: row.currency,
          employeeCount: row._count._all,
          baseSalary,
          allowances,
          deductions,
          gross,
          net: gross.minus(deductions),
        };
      }),
      headcount: {
        active: activeEmployees,
        withSalary,
        withoutSalary: activeEmployees - withSalary,
      },
    };
  }

  /** One payroll run broken down by department. */
  async byDepartment(organizationId: string, payrollRunId: string) {
    const run = await this.loadRun(organizationId, payrollRunId);
    const groups = new Map<
      string,
      {
        departmentId: string | null;
        departmentName: string;
        employeeCount: number;
        gross: Prisma.Decimal;
        deductions: Prisma.Decimal;
        net: Prisma.Decimal;
      }
    >();

    for (const item of run.items) {
      const department = item.employee.department;
      const key = department?.id ?? 'none';
      const group = groups.get(key) ?? {
        departmentId: department?.id ?? null,
        departmentName: department?.name ?? 'No department',
        employeeCount: 0,
        gross: ZERO,
        deductions: ZERO,
        net: ZERO,
      };
      group.employeeCount += 1;
      group.gross = group.gross.plus(item.gross);
      group.deductions = group.deductions.plus(item.deductions);
      group.net = group.net.plus(item.net);
      groups.set(key, group);
    }

    return {
      payrollRunId: run.id,
      year: run.periodYear,
      month: run.periodMonth,
      currency: run.currency,
      status: run.status,
      departments: [...groups.values()].sort((a, b) =>
        a.departmentName.localeCompare(b.departmentName),
      ),
    };
  }

  /** One payroll run as a CSV file. Every export is written to the audit log. */
  async exportRun(payrollRunId: string, user: AuthUser) {
    const run = await this.loadRun(user.organizationId, payrollRunId);

    const header = [
      'Employee number',
      'First name',
      'Last name',
      'Department',
      'Currency',
      'Base salary',
      'Allowances',
      'Deductions',
      'Gross',
      'Net',
    ];
    const rows = run.items.map((item) => [
      item.employee.employeeNumber,
      item.employee.firstName,
      item.employee.lastName,
      item.employee.department?.name ?? '',
      item.currency,
      item.baseSalary.toFixed(2),
      item.allowances.toFixed(2),
      item.deductions.toFixed(2),
      item.gross.toFixed(2),
      item.net.toFixed(2),
    ]);
    const csv = [header, ...rows]
      .map((row) => row.map(csvCell).join(','))
      .join('\r\n');

    await this.audit.log({
      organizationId: user.organizationId,
      actorId: user.userId,
      action: 'finance.report.exported',
      category: 'finance',
      targetType: 'payroll_run',
      targetId: run.id,
      correlationId: user.requestId,
      metadata: { format: 'csv', rows: rows.length },
    });

    const month = String(run.periodMonth).padStart(2, '0');
    return {
      filename: `payroll-${run.periodYear}-${month}-${run.currency}.csv`,
      csv: `${csv}\r\n`,
    };
  }

  private async loadRun(organizationId: string, id: string) {
    const run = await this.prisma.payrollRun.findFirst({
      where: { id, organizationId },
      include: {
        items: {
          include: { employee: { select: EMPLOYEE_SUMMARY } },
          orderBy: [
            { employee: { lastName: 'asc' } },
            { employee: { firstName: 'asc' } },
          ],
        },
      },
    });
    if (!run) throw new NotFoundException('Payroll run not found');
    return run;
  }
}
