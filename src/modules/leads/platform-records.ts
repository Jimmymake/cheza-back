import { normalizePhone } from './phone.util';

/** What lead tracking needs to know about a platform player. */
export interface PlatformPlayer {
  phone: string;
  registeredAt: Date;
}

/** A deposit that reached the player's wallet. */
export interface PlatformDeposit {
  phone: string;
  at: Date;
}

function date(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Picks the player with exactly this phone number out of a `getAllUsers`
 * reply. The search also matches referral codes, so the phone is compared
 * again here. `phone` is in stored form (254712345678).
 */
export function findPlayer(
  reply: unknown,
  phone: string,
): PlatformPlayer | null {
  const users = (reply as { users?: unknown } | null)?.users;
  if (!Array.isArray(users)) return null;
  for (const user of users as Array<Record<string, unknown>>) {
    const registeredAt = date(user?.createdAt);
    if (registeredAt && normalizePhone(user.phone) === phone) {
      return { phone, registeredAt };
    }
  }
  return null;
}

/**
 * Reads one page of `getAllTransactions`. Returns the successful deposits on
 * it and the creation times of everything on the page, which is how the
 * caller knows how far back the page reaches.
 */
export function readTransactions(reply: unknown): {
  deposits: PlatformDeposit[];
  times: Date[];
} {
  const rows = (reply as { transactions?: unknown } | null)?.transactions;
  const deposits: PlatformDeposit[] = [];
  const times: Date[] = [];
  if (!Array.isArray(rows)) return { deposits, times };

  for (const row of rows as Array<Record<string, unknown>>) {
    const at = date(row?.createdAt);
    if (!at) continue;
    times.push(at);
    const phone = normalizePhone(row.phone);
    if (phone && row.type === 'deposit' && row.status === 'success') {
      deposits.push({ phone, at });
    }
  }
  return { deposits, times };
}

/** 254712345678 -> 0712345678, the form the platform stores. */
export function toPlatformPhone(phone: string): string {
  return /^254\d{9}$/.test(phone) ? `0${phone.slice(3)}` : phone;
}
