/**
 * Deterministic-ish data builders for E2E runs.
 *
 * Every run uses a timestamp+random suffix so repeated runs create fresh carriers, users,
 * drivers and announcements (unique mobile / national id / plate / smart card).
 * Times come from the SERVER's `lookups.nowTime` wherever a hall window is involved.
 */

const PLATE_LETTERS = ['ع', 'ب', 'ج', 'د', 'س', 'ص', 'ط', 'ق', 'ل', 'م', 'ن', 'و', 'ه', 'ی'];

const FA_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];

/** Text as the UI renders it: digits become Persian (GUIDELINES §6). */
export function faText(value: string): string {
  return value.replace(/[0-9]/g, (d) => FA_DIGITS[Number(d)]!);
}

/** Latin text as a digit-insensitive pattern (the UI may localize digits either way). */
export function digitAgnostic(value: string): RegExp {
  const body = value
    .split('')
    .map((ch) => (/[0-9]/.test(ch) ? '[0-9۰-۹]' : ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('');
  return new RegExp(body);
}

export function uniqueSuffix(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.toLowerCase();
}

export function randomDigits(len: number): string {
  let out = '';
  for (let i = 0; i < len; i += 1) out += Math.floor(Math.random() * 10);
  return out;
}

/** Iranian national id with a valid checksum (matches the seed helper's algorithm). */
export function validNationalId(): string {
  const base = `1${randomDigits(8)}`; // 9 digits
  const digits = base.split('').map(Number);
  const sum = digits.reduce((acc, d, i) => acc + d * (10 - i), 0);
  const r = sum % 11;
  return `${base}${r < 2 ? r : 11 - r}`;
}

export function uniqueMobile(): string {
  // 0999xxxxxxx is outside the seeded range (0912000xxxx) and is a valid IR mobile.
  return `0999${randomDigits(7)}`;
}

export function uniqueNationalId(): string {
  return validNationalId();
}

export function uniqueSmartCard(): string {
  return `9${randomDigits(9)}`;
}

export function uniquePlate(seed: number): { two: string; letter: string; three: string; iran: string } {
  const two = String(10 + (seed % 90)).padStart(2, '0');
  const three = String(100 + (seed % 900)).padStart(3, '0');
  return { two, letter: PLATE_LETTERS[seed % PLATE_LETTERS.length]!, three, iran: '63' };
}

export function futureIso(days = 400): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

/** Tehran local date "YYYY-MM-DD" (only used for fields that accept an arbitrary date, e.g. daily file). */
export function tehranDate(at: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tehran',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(at);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

/**
 * Add minutes to a server `HH:mm` value. Returns null when the result crosses midnight
 * (the driver queue only looks at *today's* hall day, so a next-day window cannot be tested).
 */
export function addMinutesHHmm(hhmm: string, minutes: number): string | null {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  const total = h * 60 + m + minutes;
  if (!Number.isFinite(total) || total < 0 || total >= 24 * 60) return null;
  return `${pad2(Math.floor(total / 60))}:${pad2(total % 60)}`;
}

/** Convert a number to Persian digits for matching text rendered by the UI. */
export function faDigits(value: string | number): string {
  return String(value).replace(/\d/g, (d) => FA_DIGITS[Number(d)]!);
}

/** Minimal byte payload that passes the daily-file server checks (ZIP magic + OOXML marker). */
export function tinyXlsxBuffer(): Buffer {
  const zipMagic = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
  const marker = Buffer.from('[Content_Types].xml', 'ascii');
  const body = Buffer.from(
    '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
  );
  return Buffer.concat([zipMagic, marker, body]);
}

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Sleep until `epochMs` (+ pad). Used only for minute-precision hall windows. */
export async function waitUntil(epochMs: number, padMs = 0): Promise<void> {
  const ms = epochMs + padMs - Date.now();
  if (ms > 0) await new Promise((r) => setTimeout(r, ms));
}
