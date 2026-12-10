import { AttendanceStatus, Prisma, WorkShift } from '@prisma/client';

/** The team works East Africa Time, which has no summer time. */
export const ZONE_OFFSET_MS = 3 * 60 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;
const SETTINGS_KEY = 'attendance';
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export interface ShiftTimes {
  /** East Africa Time, 24-hour: 08:00. */
  start: string;
  end: string;
}

export interface AttendanceSettings {
  shifts: Record<WorkShift, ShiftTimes>;
  /** Minutes after the start of a shift before a check-in counts as late. */
  graceMinutes: number;
  /**
   * The office's internet addresses (1.2.3.4) or ranges (10.0.0.0/24). People
   * without the permission to check in from anywhere must be on one of them.
   */
  officeIps: string[];
}

export const DEFAULT_ATTENDANCE: AttendanceSettings = {
  shifts: {
    DAY: { start: '08:00', end: '17:00' },
    NIGHT: { start: '20:00', end: '05:00' },
  },
  graceMinutes: 15,
  officeIps: [],
};

export const isoDay = (date: Date) => date.toISOString().slice(0, 10);
export const dayDate = (day: string) => new Date(`${day}T00:00:00Z`);

/** Today's date in Nairobi: 2026-12-07. */
export function today(now = new Date()): string {
  return isoDay(new Date(now.getTime() + ZONE_OFFSET_MS));
}

/** The instant a clock time (08:00) falls on, on a day in East Africa Time. */
export function timeOn(day: string, time: string): Date {
  return new Date(Date.parse(`${day}T${time}:00Z`) - ZONE_OFFSET_MS);
}

function shiftTimes(value: unknown, fallback: ShiftTimes): ShiftTimes {
  const given = (value ?? {}) as Partial<ShiftTimes>;
  return {
    start: TIME.test(String(given.start))
      ? String(given.start)
      : fallback.start,
    end: TIME.test(String(given.end)) ? String(given.end) : fallback.end,
  };
}

/** The company's attendance rules, with the defaults where nothing is saved. */
export function attendanceSettingsOf(
  settings: Prisma.JsonValue | null,
): AttendanceSettings {
  const stored = (
    settings && typeof settings === 'object' && !Array.isArray(settings)
      ? (settings[SETTINGS_KEY] ?? {})
      : {}
  ) as {
    shifts?: Record<string, unknown>;
    graceMinutes?: unknown;
    officeIps?: unknown;
  };
  const grace = Number(stored.graceMinutes);
  return {
    shifts: {
      DAY: shiftTimes(stored.shifts?.DAY, DEFAULT_ATTENDANCE.shifts.DAY),
      NIGHT: shiftTimes(stored.shifts?.NIGHT, DEFAULT_ATTENDANCE.shifts.NIGHT),
    },
    graceMinutes:
      Number.isInteger(grace) && grace >= 0 && grace <= 180
        ? grace
        : DEFAULT_ATTENDANCE.graceMinutes,
    officeIps: Array.isArray(stored.officeIps)
      ? stored.officeIps.map(String).filter(validOfficeAddress)
      : [],
  };
}

export function withAttendanceSettings(
  settings: Prisma.JsonValue | null,
  next: AttendanceSettings,
): Prisma.InputJsonValue {
  const current =
    settings && typeof settings === 'object' && !Array.isArray(settings)
      ? settings
      : {};
  return {
    ...current,
    [SETTINGS_KEY]: next,
  } as unknown as Prisma.InputJsonValue;
}

/**
 * The working day a check-in belongs to. A night shift belongs to the day it
 * started on, so someone arriving after midnight is (very) late for
 * yesterday's shift, not early for today's.
 */
export function workDay(now: Date, shift: WorkShift): string {
  const local = new Date(now.getTime() + ZONE_OFFSET_MS);
  if (shift === 'NIGHT' && local.getUTCHours() < 12) {
    return isoDay(new Date(local.getTime() - DAY_MS));
  }
  return isoDay(local);
}

/** Present, or late when the check-in came after the start plus the grace. */
export function statusFor(
  checkIn: Date,
  day: string,
  shift: WorkShift,
  settings: AttendanceSettings,
): AttendanceStatus {
  const start = timeOn(day, settings.shifts[shift].start).getTime();
  const allowed = start + settings.graceMinutes * 60 * 1000;
  return checkIn.getTime() > allowed ? 'LATE' : 'PRESENT';
}

/** 1.2.3.4 out of ::ffff:1.2.3.4; the local machine in one spelling. */
export function normalizeIp(ip?: string | null): string {
  const value = (ip ?? '').trim().toLowerCase();
  if (value === '::1') return '127.0.0.1';
  return value.startsWith('::ffff:') ? value.slice(7) : value;
}

function ipv4Number(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let total = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return null;
    total = total * 256 + Number(part);
  }
  return total;
}

/** An address (1.2.3.4, or an IPv6 one) or an IPv4 range (10.0.0.0/24). */
export function validOfficeAddress(value: string): boolean {
  const [address, prefix, extra] = value.trim().split('/');
  if (extra !== undefined) return false;
  if (prefix !== undefined) {
    return (
      ipv4Number(address) !== null &&
      /^\d{1,2}$/.test(prefix) &&
      Number(prefix) <= 32
    );
  }
  return (
    ipv4Number(address) !== null ||
    (/^[0-9a-f:]+$/i.test(address) && address.includes(':'))
  );
}

/** Whether a request from this address comes from one of the listed offices. */
export function ipAllowed(
  ip: string | null | undefined,
  list: string[],
): boolean {
  const from = normalizeIp(ip);
  if (!from) return false;
  return list.some((entry) => {
    const [address, prefix] = entry.trim().split('/');
    if (prefix === undefined) return normalizeIp(address) === from;
    const range = ipv4Number(address);
    const given = ipv4Number(from);
    if (range === null || given === null) return false;
    const size = 2 ** (32 - Number(prefix));
    return Math.floor(given / size) === Math.floor(range / size);
  });
}

/** How long a check-in with no check-out still counts as being at work. */
export const OPEN_FOR_MS = 24 * 60 * 60 * 1000;

/**
 * Who may change nothing until they have checked in: telemarketers. A Lead
 * Telemarketer and the Super Admin run the floor and are never held back.
 */
export function worksOnlyCheckedIn(roles: string[]): boolean {
  return (
    roles.includes('TELEMARKETER') &&
    !roles.includes('TELEMARKETER_LEAD') &&
    !roles.includes('SUPER_ADMIN')
  );
}
