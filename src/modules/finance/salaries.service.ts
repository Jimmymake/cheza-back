import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PayrollRunStatus, Prisma, SalaryRecord } from '@prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { AuditService } from '@/modules/audit/audit.service';
import { AuthUser } from '@/types/auth-user.interface';
import {
  CreateSalaryDto,
  SalaryEmployeesQueryDto,
  UpdateSalaryDto,
} from './dto/salary.dto';
import {
  Decimal,
  EMPLOYEE_SUMMARY,
  dayBefore,
  effectiveOn,
  pageMeta,
  paging,
  parseDateOnly,
  todayUtc,
  toMoney,
} from './finance.util';

/** Adds the two derived totals every screen needs. */
export function presentSalary(record: SalaryRecord) {
  const gross = record.baseSalary.plus(record.allowances);
  return { ...record, gross, net: gross.minus(record.deductions) };
}

function assertDeductionsFit(
  baseSalary: Decimal,
  allowances: Decimal,
  deductions: Decimal,
) {
  if (deductions.greaterThan(baseSalary.plus(allowances))) {
    throw new BadRequestException(
      'Deductions cannot be more than base salary plus allowances',
    );
  }
}

@Injectable()
export class SalariesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Every employee in the organization with their current salary, if any. */
  async listEmployees(query: SalaryEmployeesQueryDto, user: AuthUser) {
    const organizationId = user.organizationId;
    const { page, limit, skip } = paging(query.page, query.limit);
    const current = { organizationId, ...effectiveOn(todayUtc()) };
    const search = query.search?.trim();

    const where: Prisma.EmployeeWhereInput = {
      organizationId,
      deletedAt: null,
      ...(query.departmentId ? { departmentId: query.departmentId } : {}),
      ...(search
        ? {
            OR: [
              { firstName: { contains: search, mode: 'insensitive' } },
              { lastName: { contains: search, mode: 'insensitive' } },
              { employeeNumber: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
      ...(query.missingOnly ? { salaryRecords: { none: current } } : {}),
    };

    const [employees, total] = await Promise.all([
      this.prisma.employee.findMany({
        where,
        select: {
          ...EMPLOYEE_SUMMARY,
          salaryRecords: {
            where: current,
            orderBy: { effectiveFrom: 'desc' },
            take: 1,
          },
        },
        orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.employee.count({ where }),
    ]);

    await this.logView(user, {
      bulk: true,
      results: employees.length,
      page,
    });

    return {
      data: employees.map(({ salaryRecords, ...employee }) => ({
        employee,
        currentSalary: salaryRecords[0]
          ? presentSalary(salaryRecords[0])
          : null,
      })),
      meta: pageMeta(page, limit, total),
    };
  }

  /** One employee's full salary history, newest first. */
  async history(employeeId: string, user: AuthUser) {
    const organizationId = user.organizationId;
    const employee = await this.prisma.employee.findFirst({
      where: { id: employeeId, organizationId, deletedAt: null },
      select: EMPLOYEE_SUMMARY,
    });
    if (!employee) throw new NotFoundException('Employee not found');

    const records = await this.prisma.salaryRecord.findMany({
      where: { organizationId, employeeId },
      orderBy: { effectiveFrom: 'desc' },
    });

    await this.logView(user, { bulk: false }, employeeId);

    return { employee, records: records.map(presentSalary) };
  }

  /** Salary data is sensitive, so every view is written to the audit log. */
  private logView(
    user: AuthUser,
    metadata: Record<string, unknown>,
    employeeId?: string,
  ) {
    return this.audit.log({
      organizationId: user.organizationId,
      actorId: user.userId,
      action: 'salary.viewed',
      category: 'salary',
      targetType: employeeId ? 'employee' : null,
      targetId: employeeId ?? null,
      correlationId: user.requestId,
      metadata,
    });
  }

  /**
   * Adds a new salary for an employee. The previous salary, if still open, is
   * closed the day before the new one starts, so history never overlaps.
   */
  async create(dto: CreateSalaryDto, user: AuthUser) {
    const organizationId = user.organizationId;
    const effectiveFrom = parseDateOnly(dto.effectiveFrom);
    const baseSalary = toMoney(dto.baseSalary);
    const allowances = toMoney(dto.allowances ?? 0);
    const deductions = toMoney(dto.deductions ?? 0);
    assertDeductionsFit(baseSalary, allowances, deductions);

    const record = await this.prisma.$transaction(async (tx) => {
      // Lock the employee row so two salary changes cannot interleave.
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM employees
        WHERE id = ${dto.employeeId}::uuid
          AND "organizationId" = ${organizationId}::uuid
          AND deleted_at IS NULL
        FOR UPDATE`;
      if (locked.length === 0) {
        throw new NotFoundException('Employee not found');
      }

      const latest = await tx.salaryRecord.findFirst({
        where: { organizationId, employeeId: dto.employeeId },
        orderBy: { effectiveFrom: 'desc' },
      });

      if (latest && latest.effectiveFrom >= effectiveFrom) {
        throw new ConflictException({
          code: 'SALARY_DATE_CONFLICT',
          message:
            'This employee already has a salary starting on or after that date. Choose a later date or correct the existing record.',
        });
      }

      if (latest && (!latest.effectiveTo || latest.effectiveTo >= effectiveFrom)) {
        await tx.salaryRecord.update({
          where: { id: latest.id },
          data: { effectiveTo: dayBefore(effectiveFrom), updatedById: user.userId },
        });
      }

      const created = await tx.salaryRecord.create({
        data: {
          organizationId,
          employeeId: dto.employeeId,
          currency: dto.currency,
          baseSalary,
          allowances,
          deductions,
          effectiveFrom,
          notes: dto.notes,
          createdById: user.userId,
          updatedById: user.userId,
        },
      });

      // Amounts are deliberately left out of the audit trail.
      await this.audit.log(
        {
          organizationId,
          actorId: user.userId,
          action: 'salary.created',
          category: 'salary',
          targetType: 'salary_record',
          targetId: created.id,
          correlationId: user.requestId,
          metadata: {
            employeeId: created.employeeId,
            currency: created.currency,
            effectiveFrom: dto.effectiveFrom,
            replacedSalaryRecordId: latest?.id ?? null,
          },
        },
        tx,
      );

      return created;
    });

    return presentSalary(record);
  }

  /**
   * Corrects a salary record. Records already used in a finalized or paid
   * payroll run are locked; add a new salary record instead.
   */
  async update(id: string, dto: UpdateSalaryDto, user: AuthUser) {
    const organizationId = user.organizationId;
    const changedFields = Object.keys(dto).filter(
      (key) => dto[key as keyof UpdateSalaryDto] !== undefined,
    );
    if (changedFields.length === 0) {
      throw new BadRequestException('No changes were provided');
    }

    const record = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.salaryRecord.findFirst({
        where: { id, organizationId },
      });
      if (!existing) throw new NotFoundException('Salary record not found');

      const usedInLockedRun = await tx.payrollItem.findFirst({
        where: {
          organizationId,
          salaryRecordId: id,
          payrollRun: {
            status: { in: [PayrollRunStatus.FINALIZED, PayrollRunStatus.PAID] },
          },
        },
        select: { id: true },
      });
      if (usedInLockedRun) {
        throw new ConflictException({
          code: 'SALARY_LOCKED',
          message:
            'This salary was used in a finalized payroll run and can no longer be edited. Add a new salary record instead.',
        });
      }

      const baseSalary =
        dto.baseSalary !== undefined
          ? toMoney(dto.baseSalary)
          : existing.baseSalary;
      const allowances =
        dto.allowances !== undefined
          ? toMoney(dto.allowances)
          : existing.allowances;
      const deductions =
        dto.deductions !== undefined
          ? toMoney(dto.deductions)
          : existing.deductions;
      assertDeductionsFit(baseSalary, allowances, deductions);

      const updated = await tx.salaryRecord.update({
        where: { id },
        data: {
          baseSalary,
          allowances,
          deductions,
          ...(dto.currency !== undefined ? { currency: dto.currency } : {}),
          ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
          updatedById: user.userId,
        },
      });

      await this.audit.log(
        {
          organizationId,
          actorId: user.userId,
          action: 'salary.updated',
          category: 'salary',
          targetType: 'salary_record',
          targetId: id,
          correlationId: user.requestId,
          metadata: { employeeId: existing.employeeId, changedFields },
        },
        tx,
      );

      return updated;
    });

    return presentSalary(record);
  }
}
