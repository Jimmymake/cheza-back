import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EmploymentStatus, PayrollRunStatus, Prisma } from '@prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { AuditService } from '@/modules/audit/audit.service';
import { AuthUser } from '@/types/auth-user.interface';
import { CreatePayrollRunDto, PayrollRunQueryDto } from './dto/payroll.dto';
import {
  EMPLOYEE_SUMMARY,
  ZERO,
  effectiveOn,
  pageMeta,
  paging,
  periodBounds,
} from './finance.util';

const USER_NAME = { id: true, firstName: true, lastName: true } as const;

interface Period {
  organizationId: string;
  year: number;
  month: number;
  currency: string;
}

@Injectable()
export class PayrollService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async findAll(organizationId: string, query: PayrollRunQueryDto) {
    const { page, limit, skip } = paging(query.page, query.limit);
    const where: Prisma.PayrollRunWhereInput = {
      organizationId,
      ...(query.year ? { periodYear: query.year } : {}),
      ...(query.status ? { status: query.status } : {}),
    };

    const [runs, total] = await Promise.all([
      this.prisma.payrollRun.findMany({
        where,
        orderBy: [
          { periodYear: 'desc' },
          { periodMonth: 'desc' },
          { createdAt: 'desc' },
        ],
        skip,
        take: limit,
      }),
      this.prisma.payrollRun.count({ where }),
    ]);

    return { data: runs, meta: pageMeta(page, limit, total) };
  }

  /** A run with every employee line in it. */
  async findOne(organizationId: string, id: string) {
    const run = await this.prisma.payrollRun.findFirst({
      where: { id, organizationId },
      include: {
        createdBy: { select: USER_NAME },
        finalizedBy: { select: USER_NAME },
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

  /** Creates a draft run for one month and currency. */
  async create(dto: CreatePayrollRunDto, user: AuthUser) {
    const period: Period = {
      organizationId: user.organizationId,
      year: dto.year,
      month: dto.month,
      currency: dto.currency,
    };

    return this.prisma.$transaction(async (tx) => {
      // The partial unique index in the migration is the final guard against
      // two requests racing; this check gives the clearer error message.
      const existing = await tx.payrollRun.findFirst({
        where: {
          organizationId: period.organizationId,
          periodYear: period.year,
          periodMonth: period.month,
          currency: period.currency,
          status: { not: PayrollRunStatus.CANCELLED },
        },
        select: { id: true },
      });
      if (existing) {
        throw new ConflictException({
          code: 'PAYROLL_RUN_EXISTS',
          message:
            'A payroll run already exists for this month and currency. Cancel it first to run the month again.',
          details: { payrollRunId: existing.id },
        });
      }

      const calculation = await this.calculate(tx, period);
      const run = await tx.payrollRun.create({
        data: {
          organizationId: period.organizationId,
          periodYear: period.year,
          periodMonth: period.month,
          currency: period.currency,
          notes: dto.notes,
          createdById: user.userId,
          ...calculation.totals,
        },
      });
      await tx.payrollItem.createMany({
        data: calculation.items.map((item) => ({
          ...item,
          payrollRunId: run.id,
        })),
      });

      await this.audit.log(
        {
          organizationId: period.organizationId,
          actorId: user.userId,
          action: 'payroll.created',
          category: 'payroll',
          targetType: 'payroll_run',
          targetId: run.id,
          correlationId: user.requestId,
          metadata: {
            year: period.year,
            month: period.month,
            currency: period.currency,
            employeeCount: run.employeeCount,
          },
        },
        tx,
      );

      return {
        data: run,
        meta: { employeesNotIncluded: calculation.employeesNotIncluded },
      };
    });
  }

  /** Rebuilds a draft run from the salaries as they stand now. */
  async recalculate(id: string, user: AuthUser) {
    const organizationId = user.organizationId;

    return this.prisma.$transaction(async (tx) => {
      // Lock the run so it cannot be finalized halfway through a rebuild.
      await tx.$queryRaw`
        SELECT id FROM payroll_runs
        WHERE id = ${id}::uuid AND organization_id = ${organizationId}::uuid
        FOR UPDATE`;
      const run = await tx.payrollRun.findFirst({
        where: { id, organizationId },
      });
      if (!run) throw new NotFoundException('Payroll run not found');
      if (run.status !== PayrollRunStatus.DRAFT) {
        throw this.invalidStatus(run.status, 'recalculated');
      }

      const calculation = await this.calculate(tx, {
        organizationId,
        year: run.periodYear,
        month: run.periodMonth,
        currency: run.currency,
      });

      await tx.payrollItem.deleteMany({ where: { payrollRunId: id } });
      await tx.payrollItem.createMany({
        data: calculation.items.map((item) => ({ ...item, payrollRunId: id })),
      });
      const updated = await tx.payrollRun.update({
        where: { id },
        data: calculation.totals,
      });

      await this.audit.log(
        {
          organizationId,
          actorId: user.userId,
          action: 'payroll.recalculated',
          category: 'payroll',
          targetType: 'payroll_run',
          targetId: id,
          correlationId: user.requestId,
          metadata: { employeeCount: updated.employeeCount },
        },
        tx,
      );

      return {
        data: updated,
        meta: { employeesNotIncluded: calculation.employeesNotIncluded },
      };
    });
  }

  /** Locks a draft. After this the amounts can no longer change. */
  finalize(id: string, user: AuthUser) {
    return this.transition(id, user, {
      from: [PayrollRunStatus.DRAFT],
      data: {
        status: PayrollRunStatus.FINALIZED,
        finalizedById: user.userId,
        finalizedAt: new Date(),
      },
      action: 'payroll.finalized',
      verb: 'finalized',
    });
  }

  markPaid(id: string, user: AuthUser) {
    return this.transition(id, user, {
      from: [PayrollRunStatus.FINALIZED],
      data: { status: PayrollRunStatus.PAID, paidAt: new Date() },
      action: 'payroll.paid',
      verb: 'marked as paid',
    });
  }

  /** A paid run can never be cancelled. */
  cancel(id: string, user: AuthUser) {
    return this.transition(id, user, {
      from: [PayrollRunStatus.DRAFT, PayrollRunStatus.FINALIZED],
      data: { status: PayrollRunStatus.CANCELLED, cancelledAt: new Date() },
      action: 'payroll.cancelled',
      verb: 'cancelled',
    });
  }

  /**
   * Moves a run between statuses. The status check is part of the UPDATE
   * itself, so two people acting at once cannot both succeed.
   */
  private transition(
    id: string,
    user: AuthUser,
    change: {
      from: PayrollRunStatus[];
      data: Prisma.PayrollRunUncheckedUpdateManyInput;
      action: string;
      verb: string;
    },
  ) {
    const organizationId = user.organizationId;

    return this.prisma.$transaction(async (tx) => {
      const result = await tx.payrollRun.updateMany({
        where: { id, organizationId, status: { in: change.from } },
        data: change.data,
      });

      if (result.count === 0) {
        const run = await tx.payrollRun.findFirst({
          where: { id, organizationId },
          select: { status: true },
        });
        if (!run) throw new NotFoundException('Payroll run not found');
        throw this.invalidStatus(run.status, change.verb);
      }

      await this.audit.log(
        {
          organizationId,
          actorId: user.userId,
          action: change.action,
          category: 'payroll',
          targetType: 'payroll_run',
          targetId: id,
          correlationId: user.requestId,
        },
        tx,
      );

      return tx.payrollRun.findFirstOrThrow({ where: { id, organizationId } });
    });
  }

  private invalidStatus(status: PayrollRunStatus, verb: string) {
    return new ConflictException({
      code: 'PAYROLL_INVALID_STATUS',
      message: `A ${status.toLowerCase()} payroll run cannot be ${verb}`,
      details: { status },
    });
  }

  /**
   * Works out who is paid for a period and how much.
   *
   * An employee is included when they were employed at some point in the
   * month and have a salary in the run's currency on the month's last day.
   * Pay is the full monthly amount; nothing is prorated.
   */
  private async calculate(tx: Prisma.TransactionClient, period: Period) {
    const { organizationId, currency } = period;
    const { start, end } = periodBounds(period.year, period.month);

    const employed: Prisma.EmployeeWhereInput = {
      organizationId,
      deletedAt: null,
      AND: [
        { OR: [{ hireDate: null }, { hireDate: { lte: end } }] },
        {
          OR: [
            { employmentStatus: { not: EmploymentStatus.TERMINATED } },
            { terminationDate: { gte: start } },
          ],
        },
      ],
    };

    const records = await tx.salaryRecord.findMany({
      where: {
        organizationId,
        currency,
        ...effectiveOn(end),
        employee: employed,
      },
      orderBy: { effectiveFrom: 'desc' },
    });
    const employedCount = await tx.employee.count({ where: employed });

    // Salary windows should never overlap; keep the newest if they ever do.
    const seen = new Set<string>();
    const items = records
      .filter((record) => {
        if (seen.has(record.employeeId)) return false;
        seen.add(record.employeeId);
        return true;
      })
      .map((record) => {
        const gross = record.baseSalary.plus(record.allowances);
        return {
          organizationId,
          employeeId: record.employeeId,
          salaryRecordId: record.id,
          currency,
          baseSalary: record.baseSalary,
          allowances: record.allowances,
          deductions: record.deductions,
          gross,
          net: gross.minus(record.deductions),
        };
      });

    if (items.length === 0) {
      throw new BadRequestException({
        code: 'PAYROLL_NO_EMPLOYEES',
        message: `No employees have a ${currency} salary for this month, so there is nothing to pay.`,
      });
    }

    return {
      items,
      employeesNotIncluded: employedCount - items.length,
      totals: {
        employeeCount: items.length,
        totalGross: items.reduce((sum, item) => sum.plus(item.gross), ZERO),
        totalDeductions: items.reduce(
          (sum, item) => sum.plus(item.deductions),
          ZERO,
        ),
        totalNet: items.reduce((sum, item) => sum.plus(item.net), ZERO),
      },
    };
  }
}
