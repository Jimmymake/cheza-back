/**
 * Turns a phone number as people type it into digits with the country code:
 * 0712 345 678, +254712345678 and 712345678 all become 254712345678.
 * A spreadsheet often drops the leading zero, so a bare 9-digit Kenyan mobile
 * number is accepted too. Returns null for anything that is not a number.
 */
export function normalizePhone(input: unknown): string | null {
  if (typeof input !== 'string' && typeof input !== 'number') return null;
  let digits = String(input).replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);

  if (/^0[17]\d{8}$/.test(digits)) return `254${digits.slice(1)}`;
  if (/^[17]\d{8}$/.test(digits)) return `254${digits}`;
  if (/^254[17]\d{8}$/.test(digits)) return digits;
  // Another country: keep it as long as it looks like a full number.
  if (/^[1-9]\d{9,14}$/.test(digits) && !digits.startsWith('254'))
    return digits;
  return null;
}
