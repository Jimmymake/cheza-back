import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AttendanceStatus, Prisma } from '@prisma/client';
import { AuditService } from '@/modules/audit/audit.service';
import { PrismaService } from '@/prisma/prisma.service';
import { AuthUser } from '@/types/auth-user.interface';
import { AttendanceCodeService, CheckAction } from './attendance-code.service';
import { OfficeAddressService } from './office-address.service';
import {
  AttendanceSettings,
  DAY_MS,
  OPEN_FOR_MS,
  attendanceSettingsOf,
  dayDate,
  ipAllowed,
  isoDay,
  normalizeIp,
  statusFor,
  timeOn,
  today,
  withAttendanceSettings,
  workDay,
  worksOnlyCheckedIn,
} from './attendance-rules';
import {
  AttendanceSettingsDto,
  CorrectAttendanceDto,
  OfficeAddressDto,
  SetShiftDto,
} from './dto/attendance.dto';

export { today };

const MAX_SUMMARY_DAYS = 366;
/** People still expected at work. */
const WORKING = ['ACTIVE', 'PROBATION', 'ON_LEAVE'] as const;
/** A check-in left open longer than this can only be closed by a supervisor. */
/** With no check-out, work is counted for this long after the check-in. */
const WORK_WINDOW_HOURS = 16;
export const ANYWHERE_PERMISSION = 'attendance:anywhere';

function emptyCounts(): Record<AttendanceStatus, number> {
  return { PRESENT: 0, LATE: 0, ABSENT: 0, ON_LEAVE: 0 };
}

const minutesBetween = (from: Date | null, to: Date | null) =>
  from && to
    ? Math.max(0, Math.round((to.getTime() - from.getTime()) / 60000))
    : null;

interface WorkRow {
  employeeId: string;
  calls: number;
  numbers: number;
}
interface CreditRow {
  employeeId: string;
  registered: number;
  deposited: number;
  amount: string | null;
}

/**
 * Attendance. Everyone checks themselves in when they start and out when
 * they finish, each time with a code sent to their email, from the office
 * unless they may check in from anywhere. Nobody marks the register for
 * them; a supervisor can only correct a day afterwards, and that is recorded.
 */
@Injectable()
export class AttendanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly codes: AttendanceCodeService,
    private readonly offices: OfficeAddressService,
  ) {}

  /** Where the caller stands today: to check in, to check out, or done. */
  async me(user: AuthUser, ip?: string | null, now = new Date()) {
    const [employee, settings] = await Promise.all([
      this.self(user),
      this.settings(user.organizationId),
    ]);
    if (!employee) return { employee: false as const };

    const open = await this.openRecord(employee.id, now);
    const day = workDay(now, employee.shift);
    const record =
      open ??
      (await this.prisma.attendance.findUnique({
        where: {
          employeeId_date: { employeeId: employee.id, date: dayDate(day) },
        },
      }));
    const place = this.place(user, ip, settings);
    // Several people turned away from one address means the office's
    // address has probably changed: the Super Admin is told.
    if (!place.allowed) {
      await this.offices.refused(
        user.organizationId,
        user.userId,
        normalizeIp(ip),
      );
    }
    return {
      employee: true as const,
      shift: employee.shift,
      shiftTimes: settings.shifts[employee.shift],
      /** True while the person may only view: see CheckedInGuard. */
      viewOnly: worksOnlyCheckedIn(user.roles) && !open,
      /** What the person should do next. */
      next: (open ? 'CHECK_OUT' : record?.checkInAt ? 'DONE' : 'CHECK_IN') as
        'CHECK_IN' | 'CHECK_OUT' | 'DONE',
      day: record ? isoDay(record.date) : day,
      checkInAt: record?.checkInAt ?? null,
      checkOutAt: record?.checkOutAt ?? null,
      status: record?.status ?? null,
      minutes: minutesBetween(
        record?.checkInAt ?? null,
        record?.checkOutAt ?? null,
      ),
      /** False when the person must be at the office and is not. */
      allowedHere: place.allowed,
      anywhere: place.anywhere,
      /** False only when the server cannot send email. */
      codeRequired: this.codes.required(),
    };
  }

  /** Emails the code for the caller's next step. */
  async requestCode(action: CheckAction, user: AuthUser, ip?: string | null) {
    await this.assertMay(action, user, ip);
    if (!this.codes.required()) {
      return { sentTo: null, expiresInSeconds: 0 };
    }
    const person = await this.prisma.user.findUniqueOrThrow({
      where: { id: user.userId },
      select: { email: true, firstName: true },
    });
    return this.codes.send({ userId: user.userId, ...person }, action);
  }

  /** Records the check-in or check-out once the emailed code is right. */
  async check(
    action: CheckAction,
    code: string | undefined,
    user: AuthUser,
    ip?: string | null,
    now = new Date(),
  ) {
    const { employee, settings, open } = await this.assertMay(
      action,
      user,
      ip,
      now,
    );
    if (this.codes.required()) {
      if (!code) {
        throw new BadRequestException({
          code: 'ATTENDANCE_CODE_INVALID',
          message: 'Enter the code from your email',
        });
      }
      await this.codes.verify(user.userId, action, code);
    }

    const address = normalizeIp(ip) || null;
    if (action === 'IN') {
      const day = workDay(now, employee.shift);
      const data = {
        status: statusFor(now, day, employee.shift, settings),
        shift: employee.shift,
        checkInAt: now,
        checkInIp: address,
        markedById: user.userId,
      };
      await this.prisma.attendance.upsert({
        where: {
          employeeId_date: { employeeId: employee.id, date: dayDate(day) },
        },
        update: data,
        create: {
          ...data,
          organizationId: user.organizationId,
          employeeId: employee.id,
          date: dayDate(day),
        },
      });
      await this.audit.log({
        organizationId: user.organizationId,
        actorId: user.userId,
        action: 'attendance.checked_in',
        category: 'attendance',
        targetType: 'employee',
        targetId: employee.id,
        correlationId: user.requestId,
        metadata: { day, shift: employee.shift, status: data.status },
      });
    } else {
      await this.prisma.attendance.update({
        where: { id: open!.id },
        data: { checkOutAt: now, checkOutIp: address },
      });
      await this.audit.log({
        organizationId: user.organizationId,
        actorId: user.userId,
        action: 'attendance.checked_out',
        category: 'attendance',
        targetType: 'employee',
        targetId: employee.id,
        correlationId: user.requestId,
        metadata: {
          day: isoDay(open!.date),
          minutes: minutesBetween(open!.checkInAt, now),
        },
      });
    }
    return this.me(user, ip, now);
  }

  /** Everyone the caller may see, with their times and work for the day. */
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
        shift: true,
        employmentStatus: true,
        department: { select: { id: true, name: true } },
        designation: { select: { name: true } },
        attendance: {
          where: { date: dayDate(date) },
          select: {
            status: true,
            note: true,
            shift: true,
            checkInAt: true,
            checkOutAt: true,
            correctedAt: true,
            updatedAt: true,
          },
        },
      },
      orderBy: [
        { department: { name: 'asc' } },
        { firstName: 'asc' },
        { lastName: 'asc' },
      ],
    });
    const work = await this.workDone(user.organizationId, date);
    const past = date < today();

    const counts = emptyCounts();
    let notCheckedIn = 0;
    let noCheckOut = 0;
    const people = employees.map(
      ({ attendance, employmentStatus, ...employee }) => {
        const mark = attendance[0] ?? null;
        // Nobody is marked absent by hand: a past day without a check-in is
        // an absence, and someone on leave is on leave.
        const status: AttendanceStatus | null =
          mark?.status ??
          (employmentStatus === 'ON_LEAVE'
            ? 'ON_LEAVE'
            : past
              ? 'ABSENT'
              : null);
        if (status) counts[status]++;
        else notCheckedIn++;
        if (mark?.checkInAt && !mark.checkOutAt) noCheckOut++;
        return {
          ...employee,
          shift: mark?.shift ?? employee.shift,
          status,
          note: mark?.note ?? null,
          checkInAt: mark?.checkInAt ?? null,
          checkOutAt: mark?.checkOutAt ?? null,
          /** Minutes between the two; null until both are known. */
          minutes: minutesBetween(
            mark?.checkInAt ?? null,
            mark?.checkOutAt ?? null,
          ),
          corrected: Boolean(mark?.correctedAt),
          markedAt: mark?.updatedAt ?? null,
          /** What the system saw them do while checked in; null where it sees nothing. */
          work: work.get(employee.id) ?? null,
        };
      },
    );
    const marked = people.length - notCheckedIn;
    return {
      date,
      canMark: user.permissions.includes('attendance:manage'),
      total: people.length,
      marked,
      notMarked: notCheckedIn,
      noCheckOut,
      counts,
      people,
    };
  }

  /**
   * A supervisor puts a day right: a forgotten check-out, a wrong time, a
   * day of leave. Times are East Africa clock times on the working day; a
   * check-out at or before the check-in is taken as the next morning.
   */
  async correct(dto: CorrectAttendanceDto, user: AuthUser) {
    this.assertNotFuture(dto.date);
    const employee = await this.prisma.employee.findFirst({
      where: { ...(await this.scope(user)), id: dto.employeeId },
      select: { id: true, shift: true },
    });
    if (!employee) {
      throw new ForbiddenException({
        code: 'ATTENDANCE_OUT_OF_SCOPE',
        message:
          'You can only correct people in the departments you look after',
      });
    }
    const date = dayDate(dto.date);
    const [existing, settings] = await Promise.all([
      this.prisma.attendance.findUnique({
        where: { employeeId_date: { employeeId: employee.id, date } },
      }),
      this.settings(user.organizationId),
    ]);
    const shift = existing?.shift ?? employee.shift;

    let checkInAt = existing?.checkInAt ?? null;
    if (dto.checkIn !== undefined) {
      checkInAt = dto.checkIn ? timeOn(dto.date, dto.checkIn) : null;
      // A night shift that began after midnight began on the next calendar day.
      if (
        checkInAt &&
        shift === 'NIGHT' &&
        Number(dto.checkIn.slice(0, 2)) < 12
      ) {
        checkInAt = new Date(checkInAt.getTime() + DAY_MS);
      }
    }
    let checkOutAt = existing?.checkOutAt ?? null;
    if (dto.checkOut !== undefined) {
      checkOutAt = dto.checkOut ? timeOn(dto.date, dto.checkOut) : null;
      if (checkOutAt && checkInAt && checkOutAt <= checkInAt) {
        checkOutAt = new Date(checkOutAt.getTime() + DAY_MS);
      }
    }
    if (checkOutAt && !checkInAt) {
      throw new BadRequestException({
        code: 'ATTENDANCE_TIMES_INVALID',
        message: 'A check-out needs a check-in time',
      });
    }
    if (checkOutAt && checkInAt && checkOutAt <= checkInAt) {
      throw new BadRequestException({
        code: 'ATTENDANCE_TIMES_INVALID',
        message: 'The check-out must be after the check-in',
      });
    }
    const absent = dto.status === 'ABSENT' || dto.status === 'ON_LEAVE';
    if (absent) {
      checkInAt = null;
      checkOutAt = null;
    }
    const status =
      dto.status ??
      (checkInAt
        ? statusFor(checkInAt, dto.date, shift, settings)
        : existing?.status);
    if (!status) {
      throw new BadRequestException({
        code: 'ATTENDANCE_TIMES_INVALID',
        message: 'Give a check-in time or choose a status',
      });
    }
    if (!absent && !checkInAt) {
      throw new BadRequestException({
        code: 'ATTENDANCE_TIMES_INVALID',
        message: 'Someone present or late needs a check-in time',
      });
    }

    const data = {
      status,
      shift,
      checkInAt,
      checkOutAt,
      note: dto.note?.trim() || existing?.note || null,
      correctedById: user.userId,
      correctedAt: new Date(),
    };
    await this.prisma.$transaction(async (tx) => {
      await tx.attendance.upsert({
        where: { employeeId_date: { employeeId: employee.id, date } },
        update: data,
        create: {
          ...data,
          organizationId: user.organizationId,
          employeeId: employee.id,
          date,
          markedById: user.userId,
        },
      });
      await this.audit.log(
        {
          organizationId: user.organizationId,
          actorId: user.userId,
          action: 'attendance.corrected',
          category: 'attendance',
          targetType: 'employee',
          targetId: employee.id,
          correlationId: user.requestId,
          metadata: {
            day: dto.date,
            before: existing
              ? {
                  status: existing.status,
                  checkInAt: existing.checkInAt,
                  checkOutAt: existing.checkOutAt,
                }
              : null,
            after: { status, checkInAt, checkOutAt },
          },
        },
        tx,
      );
    });
    return this.register(dto.date, user);
  }

  /** Puts a person on the day or the night shift. */
  async setShift(dto: SetShiftDto, user: AuthUser) {
    const employee = await this.prisma.employee.findFirst({
      where: { ...(await this.scope(user)), id: dto.employeeId },
      select: { id: true, shift: true },
    });
    if (!employee) {
      throw new ForbiddenException({
        code: 'ATTENDANCE_OUT_OF_SCOPE',
        message: 'You can only change people in the departments you look after',
      });
    }
    await this.prisma.employee.update({
      where: { id: employee.id },
      data: { shift: dto.shift },
    });
    await this.audit.log({
      organizationId: user.organizationId,
      actorId: user.userId,
      action: 'attendance.shift_changed',
      category: 'attendance',
      targetType: 'employee',
      targetId: employee.id,
      correlationId: user.requestId,
      metadata: { from: employee.shift, to: dto.shift },
    });
    return { employeeId: employee.id, shift: dto.shift };
  }

  /** The shift times, the grace and the office addresses, and the caller's own address. */
  async getSettings(user: AuthUser, ip?: string | null) {
    return {
      ...(await this.settings(user.organizationId)),
      /** The address this request came from, to add the office with one click. */
      yourAddress: normalizeIp(ip) || null,
      canEdit: user.roles.includes('SUPER_ADMIN'),
      /** Addresses several people were just turned away from: a changed office address? */
      refused: await this.offices.pending(user.organizationId),
    };
  }

  /**
   * The Super Admin accepts an address people were turned away from as an
   * office address, or with `allow: false` dismisses it.
   */
  async decideAddress(
    dto: OfficeAddressDto,
    user: AuthUser,
    ip?: string | null,
  ) {
    if (!user.roles.includes('SUPER_ADMIN')) {
      throw new ForbiddenException({
        code: 'SUPER_ADMIN_ONLY',
        message: 'Only the Super Admin can change this',
      });
    }
    const organizationId = user.organizationId;
    const address = normalizeIp(dto.address);
    if (dto.allow) {
      await this.prisma.$transaction(async (tx) => {
        const organization = await tx.organization.findUniqueOrThrow({
          where: { id: organizationId },
          select: { settings: true },
        });
        const current = attendanceSettingsOf(organization.settings);
        await tx.organization.update({
          where: { id: organizationId },
          data: {
            settings: withAttendanceSettings(organization.settings, {
              ...current,
              officeIps: [...new Set([...current.officeIps, address])],
            }),
          },
        });
        await this.audit.log(
          {
            organizationId,
            actorId: user.userId,
            action: 'attendance.office_address_allowed',
            category: 'attendance',
            targetType: 'organization',
            targetId: organizationId,
            correlationId: user.requestId,
            metadata: { address },
          },
          tx,
        );
      });
    }
    await this.offices.clear(organizationId, address);
    return this.getSettings(user, ip);
  }

  async updateSettings(
    dto: AttendanceSettingsDto,
    user: AuthUser,
    ip?: string | null,
  ) {
    if (!user.roles.includes('SUPER_ADMIN')) {
      throw new ForbiddenException({
        code: 'SUPER_ADMIN_ONLY',
        message: 'Only the Super Admin can change this',
      });
    }
    const next: AttendanceSettings = {
      shifts: {
        DAY: { start: dto.dayStart, end: dto.dayEnd },
        NIGHT: { start: dto.nightStart, end: dto.nightEnd },
      },
      graceMinutes: dto.graceMinutes,
      officeIps: [...new Set(dto.officeIps.map((entry) => entry.trim()))],
    };
    const organizationId = user.organizationId;
    await this.prisma.$transaction(async (tx) => {
      const organization = await tx.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: { settings: true },
      });
      await tx.organization.update({
        where: { id: organizationId },
        data: { settings: withAttendanceSettings(organization.settings, next) },
      });
      await this.audit.log(
        {
          organizationId,
          actorId: user.userId,
          action: 'attendance.settings_updated',
          category: 'attendance',
          targetType: 'organization',
          targetId: organizationId,
          correlationId: user.requestId,
          metadata: { ...next },
        },
        tx,
      );
    });
    return this.getSettings(user, ip);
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
      ? await this.prisma.attendance.findMany({
          where: {
            employeeId: { in: employees.map((employee) => employee.id) },
            date: { gte: first, lte: last },
          },
          select: {
            employeeId: true,
            status: true,
            checkInAt: true,
            checkOutAt: true,
          },
        })
      : [];

    const totals = emptyCounts();
    const people = employees.map((employee) => {
      const counts = emptyCounts();
      let minutes = 0;
      let noCheckOut = 0;
      for (const row of rows) {
        if (row.employeeId !== employee.id) continue;
        counts[row.status]++;
        totals[row.status]++;
        minutes += minutesBetween(row.checkInAt, row.checkOutAt) ?? 0;
        if (row.checkInAt && !row.checkOutAt) noCheckOut++;
      }
      return {
        ...employee,
        ...counts,
        daysMarked:
          counts.PRESENT + counts.LATE + counts.ABSENT + counts.ON_LEAVE,
        /** Time between check-in and check-out, added up. */
        minutes,
        /** Days with a check-in and no check-out: their hours are not counted. */
        noCheckOut,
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

  /** The caller's own employee record, if they have one. */
  private self(user: AuthUser) {
    return this.prisma.employee.findFirst({
      where: {
        organizationId: user.organizationId,
        userId: user.userId,
        deletedAt: null,
      },
      select: { id: true, shift: true },
    });
  }

  private async settings(organizationId: string): Promise<AttendanceSettings> {
    const organization = await this.prisma.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: { settings: true },
    });
    return attendanceSettingsOf(organization.settings);
  }

  /** A check-in from the last day that has no check-out yet. */
  private openRecord(employeeId: string, now: Date) {
    return this.prisma.attendance.findFirst({
      where: {
        employeeId,
        checkOutAt: null,
        checkInAt: { gte: new Date(now.getTime() - OPEN_FOR_MS), lte: now },
      },
      orderBy: { checkInAt: 'desc' },
    });
  }

  /**
   * Whether the person may check in or out from where they are. Someone
   * with the permission may do it anywhere; everyone else must be on one of
   * the office addresses. Until the admin lists an office address there is
   * nothing to compare with, so nobody is turned away.
   */
  private place(
    user: AuthUser,
    ip: string | null | undefined,
    settings: AttendanceSettings,
  ) {
    const anywhere =
      user.roles.includes('SUPER_ADMIN') ||
      user.permissions.includes(ANYWHERE_PERMISSION);
    return {
      anywhere,
      allowed:
        anywhere ||
        settings.officeIps.length === 0 ||
        ipAllowed(ip, settings.officeIps),
    };
  }

  private async assertMay(
    action: CheckAction,
    user: AuthUser,
    ip?: string | null,
    now = new Date(),
  ) {
    const [employee, settings] = await Promise.all([
      this.self(user),
      this.settings(user.organizationId),
    ]);
    if (!employee) {
      throw new NotFoundException({
        code: 'ATTENDANCE_NO_EMPLOYEE',
        message:
          'Your account is not linked to an employee record yet. Ask an administrator.',
      });
    }
    if (!this.place(user, ip, settings).allowed) {
      throw new ForbiddenException({
        code: 'ATTENDANCE_NOT_AT_OFFICE',
        message:
          'You can only check in and out from the office network. Ask an administrator if you work from elsewhere.',
      });
    }
    const open = await this.openRecord(employee.id, now);
    if (action === 'OUT' && !open) {
      throw new ConflictException({
        code: 'ATTENDANCE_NOT_CHECKED_IN',
        message:
          'There is no check-in to close. If you forgot to check out, your supervisor can correct the day.',
      });
    }
    if (action === 'IN') {
      const day = workDay(now, employee.shift);
      const done = await this.prisma.attendance.findUnique({
        where: {
          employeeId_date: { employeeId: employee.id, date: dayDate(day) },
        },
        select: { checkInAt: true },
      });
      if (open || done?.checkInAt) {
        throw new ConflictException({
          code: 'ATTENDANCE_ALREADY_CHECKED_IN',
          message: 'You have already checked in',
        });
      }
    }
    return { employee, settings, open };
  }

  /**
   * What the system saw each person do while they were checked in on this
   * day: calls, and the registrations and deposits counted for them. Only
   * telemarketing work is recorded in the system, so other people get none.
   */
  private async workDone(organizationId: string, day: string) {
    const date = dayDate(day);
    const window = Prisma.sql`
      FROM attendance a
      JOIN employees e ON e.id = a.employee_id AND e.user_id IS NOT NULL`;
    const during = (column: string) =>
      Prisma.sql`${Prisma.raw(column)} >= a.check_in_at
        AND ${Prisma.raw(column)} < COALESCE(a.check_out_at,
              a.check_in_at + (${WORK_WINDOW_HOURS} * interval '1 hour'))`;
    const where = Prisma.sql`
      WHERE a.organization_id = ${organizationId}::uuid
        AND a.date = ${date}::date AND a.check_in_at IS NOT NULL`;
    const [calls, credits] = await Promise.all([
      this.prisma.$queryRaw<WorkRow[]>`
        SELECT e.id AS "employeeId", count(*)::int AS calls,
               count(DISTINCT k.lead_id)::int AS numbers
        ${window}
        JOIN lead_calls k ON k.organization_id = a.organization_id
          AND k.user_id = e.user_id AND ${during('k.called_at')}
        ${where} GROUP BY 1`,
      this.prisma.$queryRaw<CreditRow[]>`
        SELECT e.id AS "employeeId",
               count(*) FILTER (WHERE c.kind = 'REGISTRATION')::int AS registered,
               count(DISTINCT c.lead_id) FILTER (WHERE c.kind = 'DEPOSIT')::int AS deposited,
               sum(c.amount) FILTER (WHERE c.kind = 'DEPOSIT')::text AS amount
        ${window}
        JOIN lead_credits c ON c.organization_id = a.organization_id
          AND c.user_id = e.user_id AND ${during('c.occurred_at')}
        ${where} GROUP BY 1`,
    ]);
    const work = new Map<
      string,
      {
        calls: number;
        numbers: number;
        registered: number;
        deposited: number;
        depositAmount: string;
      }
    >();
    const blank = () => ({
      calls: 0,
      numbers: 0,
      registered: 0,
      deposited: 0,
      depositAmount: '0.00',
    });
    for (const row of calls ?? []) {
      work.set(row.employeeId, {
        ...blank(),
        calls: row.calls,
        numbers: row.numbers,
      });
    }
    for (const row of credits ?? []) {
      work.set(row.employeeId, {
        ...(work.get(row.employeeId) ?? blank()),
        registered: row.registered,
        deposited: row.deposited,
        depositAmount: new Prisma.Decimal(row.amount ?? 0).toFixed(2),
      });
    }
    return work;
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
