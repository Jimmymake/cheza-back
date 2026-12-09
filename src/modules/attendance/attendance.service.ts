import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { AttendanceStatus, Prisma } from '@prisma/client';
import { AuditService } from '@/modules/audit/audit.service';
import { PrismaService } from '@/prisma/prisma.service';
import { AuthUser } from '@/types/auth-user.interface';
import { MarkRegisterDto } from './dto/attendance.dto';

/** The team works East Africa Time, which has no summer time. */
const ZONE_OFFSET_MS = 3 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_SUMMARY_DAYS = 366;
/** People still expected at work. */
const WORKING = ['ACTIVE', 'PROBATION', 'ON_LEAVE'] as const;

const dayDate = (day: string) => new Date(`${day}T00:00:00Z`);
const isoDay = (date: Date) => date.toISOString().slice(0, 10);

/** Today's date in Nairobi: 2026-12-07. */
export function today(now = new Date()): string {
  return isoDay(new Date(now.getTime() + ZONE_OFFSET_MS));
}

function emptyCounts(): Record<AttendanceStatus, number> {
  return { PRESENT: 0, LATE: 0, ABSENT: 0, ON_LEAVE: 0 };
}

/**
 * The daily register. A supervisor marks each person present, late, absent or
 * on leave. Someone with `attendance:read:all` sees every department; anyone
 * else sees and marks only the department they work in themselves.
 */
@Injectable()
export class AttendanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Everyone the caller may see, with their mark for the day (or none yet). */
  async register(day: string | undefined, user: AuthUser) {
    const date = day ?? today();
    this.assertNotFuture(date);
    const employees = await this.prisma.employee.findMany({
      where: await this.scope(user),
      select: {
        id: true,
        firstName: true,
        lastName: true,
        employeeNumber: true,
        department: { select: { id: true, name: true } },
        designation: { select: { name: true } },
        attendance: {
          where: { date: dayDate(date) },
          select: { status: true, note: true, updatedAt: true },
        },
      },
      orderBy: [
        { department: { name: 'asc' } },
        { firstName: 'asc' },
        { lastName: 'asc' },
      ],
    });

    const counts = emptyCounts();
    const people = employees.map(({ attendance, ...employee }) => {
      const mark = attendance[0] ?? null;
      if (mark) counts[mark.status]++;
      return {
        ...employee,
        status: mark?.status ?? null,
        note: mark?.note ?? null,
        markedAt: mark?.updatedAt ?? null,
      };
    });
    const marked = people.filter((person) => person.status).length;
    return {
      date,
      canMark: user.permissions.includes('attendance:manage'),
      total: people.length,
      marked,
      notMarked: people.length - marked,
      counts,
      people,
    };
  }

  /** Saves marks for a day. Marking someone again replaces their mark. */
  async mark(dto: MarkRegisterDto, user: AuthUser) {
    this.assertNotFuture(dto.date);
    const ids = [...new Set(dto.entries.map((entry) => entry.employeeId))];
    const allowed = await this.prisma.employee.findMany({
      where: { ...(await this.scope(user)), id: { in: ids } },
      select: { id: true },
    });
    if (allowed.length !== ids.length) {
      throw new ForbiddenException({
        code: 'ATTENDANCE_OUT_OF_SCOPE',
        message: 'You can only mark people in the departments you look after',
      });
    }

    const date = dayDate(dto.date);
    // The last mark for a person in the request wins.
    const entries = new Map(
      dto.entries.map((entry) => [entry.employeeId, entry]),
    );
    await this.prisma.$transaction(async (tx) => {
      for (const entry of entries.values()) {
        const data = {
          status: entry.status,
          note: entry.note?.trim() || null,
          markedById: user.userId,
        };
        await tx.attendance.upsert({
          where: {
            employeeId_date: { employeeId: entry.employeeId, date },
          },
          update: data,
          create: {
            ...data,
            organizationId: user.organizationId,
            employeeId: entry.employeeId,
            date,
          },
        });
      }
      const counts = emptyCounts();
      for (const entry of entries.values()) counts[entry.status]++;
      await this.audit.log(
        {
          organizationId: user.organizationId,
          actorId: user.userId,
          action: 'attendance.marked',
          category: 'attendance',
          targetType: 'attendance_day',
          targetId: dto.date,
          correlationId: user.requestId,
          metadata: { people: entries.size, ...counts },
        },
        tx,
      );
    });
    return this.register(dto.date, user);
  }

  /** Each person's days present, late, absent and on leave between two days. */
  async summary(from: string, to: string, user: AuthUser) {
    const first = dayDate(from);
    const last = dayDate(to);
    if (first > last) {
      throw new BadRequestException('The start date is after the end date');
    }
    if ((last.getTime() - first.getTime()) / DAY_MS + 1 > MAX_SUMMARY_DAYS) {
      throw new BadRequestException('Choose a period of one year or less');
    }

    const employees = await this.prisma.employee.findMany({
      where: await this.scope(user),
      select: {
        id: true,
        firstName: true,
        lastName: true,
        department: { select: { name: true } },
        designation: { select: { name: true } },
      },
      orderBy: [
        { department: { name: 'asc' } },
        { firstName: 'asc' },
        { lastName: 'asc' },
      ],
    });
    const rows = employees.length
      ? await this.prisma.attendance.groupBy({
          by: ['employeeId', 'status'],
          where: {
            employeeId: { in: employees.map((employee) => employee.id) },
            date: { gte: first, lte: last },
          },
          _count: { _all: true },
        })
      : [];

    const totals = emptyCounts();
    const people = employees.map((employee) => {
      const counts = emptyCounts();
      for (const row of rows) {
        if (row.employeeId !== employee.id) continue;
        counts[row.status] = row._count._all;
        totals[row.status] += row._count._all;
      }
      return {
        ...employee,
        ...counts,
        daysMarked:
          counts.PRESENT + counts.LATE + counts.ABSENT + counts.ON_LEAVE,
      };
    });
    return { from, to, totals, people };
  }

  /** Working employees the caller looks after. */
  private async scope(user: AuthUser): Promise<Prisma.EmployeeWhereInput> {
    const where: Prisma.EmployeeWhereInput = {
      organizationId: user.organizationId,
      deletedAt: null,
      employmentStatus: { in: [...WORKING] },
    };
    if (
      user.roles.includes('SUPER_ADMIN') ||
      user.permissions.includes('attendance:read:all')
    ) {
      return where;
    }
    const self = await this.prisma.employee.findFirst({
      where: {
        organizationId: user.organizationId,
        userId: user.userId,
        deletedAt: null,
      },
      select: { departmentId: true },
    });
    // No department of their own means nobody to look after. The teams
    // inside a department (Acquisition, Conversion, Retention under
    // Telemarketers) belong to it.
    const own = self?.departmentId ?? '00000000-0000-0000-0000-000000000000';
    return {
      ...where,
      OR: [{ departmentId: own }, { department: { parentId: own } }],
    };
  }

  private assertNotFuture(day: string) {
    if (Number.isNaN(dayDate(day).getTime())) {
      throw new BadRequestException('Dates must look like 2026-12-07');
    }
    if (day > today()) {
      throw new BadRequestException('That day has not come yet');
    }
  }
}
