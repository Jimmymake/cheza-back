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
  /** The platform's transaction id and the amount, when it sent them. */
  id?: string;
  amount?: string;
}

/** Money a player moved, as the referral totals need it. */
export interface PlatformMovement {
  id: string;
  userId: string;
  type: 'DEPOSIT' | 'WITHDRAWAL';
  /** As the platform sends it: "500" or "500.00". */
  amount: string;
  at: Date;
}

/** A player listed under a referral code. */
export interface PlatformReferral {
  userId: string;
  registeredAt: Date;
  /** In stored form (254712345678), when the platform sent a usable number. */
  phone: string | null;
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
  /** Every successful deposit and withdrawal on the page, whoever made it. */
  movements: PlatformMovement[];
  times: Date[];
} {
  const rows = (reply as { transactions?: unknown } | null)?.transactions;
  const deposits: PlatformDeposit[] = [];
  const movements: PlatformMovement[] = [];
  const times: Date[] = [];
  if (!Array.isArray(rows)) return { deposits, movements, times };

  for (const row of rows as Array<Record<string, unknown>>) {
    const at = date(row?.createdAt);
    if (!at) continue;
    times.push(at);
    const phone = normalizePhone(row.phone);
    const amount = Number(row.amount);
    if (phone && row.type === 'deposit' && row.status === 'success') {
      const known =
        typeof row._id === 'string' && Number.isFinite(amount) && amount > 0;
      deposits.push(
        known
          ? { phone, at, id: row._id as string, amount: amount.toFixed(2) }
          : { phone, at },
      );
    }
    if (
      row.status === 'success' &&
      (row.type === 'deposit' || row.type === 'withdrawal') &&
      typeof row._id === 'string' &&
      typeof row.userID === 'string' &&
      Number.isFinite(amount) &&
      amount > 0
    ) {
      movements.push({
        id: row._id,
        userId: row.userID,
        type: row.type === 'deposit' ? 'DEPOSIT' : 'WITHDRAWAL',
        amount: amount.toFixed(2),
        at,
      });
    }
  }
  return { deposits, movements, times };
}

/** 254712345678 -> 0712345678, the form the platform stores. */
export function toPlatformPhone(phone: string): string {
  return /^254\d{9}$/.test(phone) ? `0${phone.slice(3)}` : phone;
}

/**
 * Players on a `getAllUsers?search=<code>` page who signed up with exactly
 * this referral code. The search is loose, so the code is compared again.
 */
export function readReferrals(
  reply: unknown,
  code: string,
): PlatformReferral[] {
  const users = (reply as { users?: unknown } | null)?.users;
  if (!Array.isArray(users)) return [];
  const found: PlatformReferral[] = [];
  for (const user of users as Array<Record<string, unknown>>) {
    const registeredAt = date(user?.createdAt);
    if (
      registeredAt &&
      typeof user._id === 'string' &&
      typeof user.referredByCode === 'string' &&
      user.referredByCode.toUpperCase() === code.toUpperCase()
    ) {
      found.push({
        userId: user._id,
        registeredAt,
        phone: normalizePhone(user.phone) ?? null,
      });
    }
  }
  return found;
}

/** The code's spelling on the platform, or null when nobody owns it. */
export function readCodeOwner(reply: unknown, code: string): string | null {
  const users = (reply as { users?: unknown } | null)?.users;
  if (!Array.isArray(users)) return null;
  for (const user of users as Array<Record<string, unknown>>) {
    if (
      typeof user?.referralCode === 'string' &&
      user.referralCode.toUpperCase() === code.toUpperCase()
    ) {
      return user.referralCode;
    }
  }
  return null;
}
