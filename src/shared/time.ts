export type UtcResult =
  | { ok: true; utcMs: number; ambiguous: boolean }
  | { ok: false; error: 'nonexistent_local_time' };

export type DayOffset = -1 | 0 | 1 | 2;

export type ArrivalResult =
  | { ok: true; utcMs: number; dayOffset: DayOffset }
  | { ok: false; error: 'nonexistent_local_time' | 'invalid_duration' };

const MAX_FLIGHT_MS = 20 * 3_600_000;
const DAY_MS = 86_400_000;
const MAX_OFFSET_MIN = 14 * 60;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^(\d{2}):(\d{2})$/;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let fmt = formatters.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(tz, fmt);
  }
  return fmt;
}

export function isValidTimeZone(tz: string): boolean {
  try {
    formatter(tz);
    return true;
  } catch {
    return false;
  }
}

function groups(pattern: RegExp, value: string): number[] {
  const match = pattern.exec(value);
  return match ? match.slice(1).map(Number) : [];
}

function dateUtc(date: string): number {
  const [y = Number.NaN, mo = Number.NaN, d = Number.NaN] = groups(DATE_RE, date);
  return Date.UTC(y, mo - 1, d);
}

export function zonedParts(
  ms: number,
  tz: string,
): { year: number; month: number; day: number; hour: number; minute: number } {
  const parts = formatter(tz).formatToParts(ms);
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute') };
}

export function offsetMinutes(ms: number, tz: string): number {
  const p = zonedParts(ms, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  return (asUtc - Math.floor(ms / 60_000) * 60_000) / 60_000;
}

export function zonedToUtc(date: string, time: string, tz: string): UtcResult {
  const [h = 0, mi = 0] = groups(TIME_RE, time);
  const naive = dateUtc(date) + h * 3_600_000 + mi * 60_000;
  const guesses = new Set<number>();
  for (const shift of [-MAX_OFFSET_MIN, 0, MAX_OFFSET_MIN]) {
    guesses.add(naive - offsetMinutes(naive + shift * 60_000, tz) * 60_000);
  }
  const valid = [...guesses].filter((u) => naive - u === offsetMinutes(u, tz) * 60_000).sort((a, b) => a - b);
  const first = valid[0];
  if (first === undefined) return { ok: false, error: 'nonexistent_local_time' };
  return { ok: true, utcMs: first, ambiguous: valid.length > 1 };
}

const pad = (n: number): string => String(n).padStart(2, '0');

export function localDate(ms: number, tz: string): string {
  const p = zonedParts(ms, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

export function localTime(ms: number, tz: string): string {
  const p = zonedParts(ms, tz);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

function shiftDate(date: string, days: number): string {
  const shifted = new Date(dateUtc(date) + days * DAY_MS);
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`;
}

export function calendarDayOffset(fromDate: string, toDate: string): number {
  return (dateUtc(toDate) - dateUtc(fromDate)) / DAY_MS;
}

export function inferArrival(
  depUtc: number,
  depLocalDate: string,
  arrTime: string,
  arrTz: string,
  override?: DayOffset,
): ArrivalResult {
  const offsets: readonly DayOffset[] = override === undefined ? [2, 1, 0, -1] : [override];
  for (const dayOffset of offsets) {
    const res = zonedToUtc(shiftDate(depLocalDate, dayOffset), arrTime, arrTz);
    if (!res.ok) {
      if (override !== undefined) return res;
      continue;
    }
    const duration = res.utcMs - depUtc;
    if (duration <= 0 || duration > MAX_FLIGHT_MS) continue;
    return { ok: true, utcMs: res.utcMs, dayOffset };
  }
  return { ok: false, error: 'invalid_duration' };
}
