import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

export type Decimal = Prisma.Decimal;

export const ZERO = new Prisma.Decimal(0);

/** Converts a validated request amount to an exact 2-decimal value. */
export function toMoney(value: number): Decimal {
  return new Prisma.Decimal(value.toFixed(2));
}

/** Parses a `YYYY-MM-DD` string as a UTC calendar date. */
export function parseDateOnly(value: string): Date {
  const date = new Date(`${value}T00:00:00.000Z`);
  if (
    Number.isNaN(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value
  ) {
    throw new BadRequestException(`"${value}" is not a valid calendar date`);
  }
  return date;
}

/** Today's calendar date in UTC, matching how `@db.Date` columns are stored. */
export function todayUtc(now: Date = new Date()): Date {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
}

export function dayBefore(date: Date): Date {
  return new Date(date.getTime() - 24 * 60 * 60 * 1000);
}

/** First and last calendar day of a payroll month (`month` is 1-12). */
export function periodBounds(year: number, month: number) {
  return {
    start: new Date(Date.UTC(year, month - 1, 1)),
    end: new Date(Date.UTC(year, month, 0)),
  };
}

/** Matches salary records whose effective window covers `date`. */
export function effectiveOn(date: Date): Prisma.SalaryRecordWhereInput {
  return {
    effectiveFrom: { lte: date },
    OR: [{ effectiveTo: null }, { effectiveTo: { gte: date } }],
  };
}

/** The employee fields finance screens may show without `employee:read`. */
export const EMPLOYEE_SUMMARY = {
  id: true,
  employeeNumber: true,
  firstName: true,
  lastName: true,
  jobTitle: true,
  employmentStatus: true,
  department: { select: { id: true, name: true } },
} satisfies Prisma.EmployeeSelect;

export const PAGE_LIMIT_MAX = 100;

export function paging(page?: number, limit?: number) {
  const safePage = Math.max(1, page ?? 1);
  const safeLimit = Math.min(PAGE_LIMIT_MAX, Math.max(1, limit ?? 50));
  return { page: safePage, limit: safeLimit, skip: (safePage - 1) * safeLimit };
}

export function pageMeta(page: number, limit: number, total: number) {
  return { page, limit, total, totalPages: Math.ceil(total / limit) };
}
