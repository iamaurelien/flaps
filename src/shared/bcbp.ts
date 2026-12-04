import { isIata, parseFlightNumber } from './validate.ts';

/** First leg of an IATA BCBP (Resolution 792, format "M"). Nothing here leaves the browser. */
export interface BoardingPass {
  passengerName: string;
  pnr: string;
  from: string;
  to: string;
  /** Airline designator, trimmed (2 characters; 3-letter ICAO designators are rejected). */
  carrier: string;
  /** Flight number as encoded (leading zeros kept, suffix kept). */
  flightNumber: string;
  dayOfYear: number;
  /** ISO date (YYYY-MM-DD) deduced from the day of year, closest to the parsing day. */
  date: string;
  compartment: string;
  /** Raw seat ("012A", "INF", empty when unassigned). */
  seat: string;
  /** Raw IATA passenger status code ("1" = checked in). */
  status: string;
  /** Legs encoded in the barcode (1–4). Only the first one is parsed. */
  legCount: number;
}

export type BcbpError =
  | { code: 'empty' }
  | { code: 'format' }
  | { code: 'truncated' }
  | { code: 'tooLong' }
  | { code: 'invalid'; field: 'legCount' | 'from' | 'to' | 'carrier' | 'flightNumber' | 'dayOfYear' | 'variableSize' };

export type BcbpResult = { ok: true; pass: BoardingPass } | { ok: false; error: BcbpError };

// Unique mandatory section (23) + first leg mandatory section (35) + variable field size (2).
const FIXED_LENGTH = 60;
/** A real 4-leg pass with a signature stays well under this; longer input is rejected before any work. */
export const BCBP_MAX_LENGTH = 1000;
const DAY_MS = 86_400_000;

/**
 * ISO date of `dayOfYear` in the year — previous, current or next — that puts it closest to `nowMs`.
 * The barcode carries no year: a pass scanned on 31 December for day 1 belongs to the next year.
 * Returns null when no candidate year has that day (day 366 around a non-leap century year).
 */
export function resolveFlightDate(dayOfYear: number, nowMs: number): string | null {
  const nowDay = Math.floor(nowMs / DAY_MS);
  const year = new Date(nowMs).getUTCFullYear();
  let best: { ms: number; distance: number } | null = null;
  for (const candidate of [year - 1, year, year + 1]) {
    const ms = Date.UTC(candidate, 0, dayOfYear);
    if (new Date(ms).getUTCFullYear() !== candidate) continue;
    const distance = Math.abs(Math.floor(ms / DAY_MS) - nowDay);
    if (!best || distance < best.distance) best = { ms, distance };
  }
  return best ? new Date(best.ms).toISOString().slice(0, 10) : null;
}

/**
 * Parses the raw text of a BCBP barcode (PDF417, Aztec, QR…). Only the fixed 60-character part is read:
 * the variable field (conditional items, airline data, signature) is skipped, so legs 2 to 4 are ignored.
 * Never throws: every rejection is a typed error.
 */
export function parseBcbp(raw: string, nowMs: number = Date.now()): BcbpResult {
  if (raw.length > BCBP_MAX_LENGTH) return { ok: false, error: { code: 'tooLong' } };
  // Trailing spaces are kept: they can belong to the variable field, whose declared size is checked below.
  // Only ASCII letters are upper-cased, so the length never changes (`ß` → `SS` would shift every field).
  const s = raw
    .replace(/[\r\n]+/g, '')
    .trimStart()
    .replace(/[a-z]/g, (c) => c.toUpperCase());
  if (s.trim().length === 0) return { ok: false, error: { code: 'empty' } };
  if (!s.startsWith('M')) return { ok: false, error: { code: 'format' } };
  if (s.length < FIXED_LENGTH) return { ok: false, error: { code: 'truncated' } };
  // The mandatory part is printable ASCII (Resolution 792); anything else means a mangled copy.
  if (/[^\x20-\x7E]/.test(s.slice(0, FIXED_LENGTH))) return { ok: false, error: { code: 'format' } };

  if (!/^[1-4]$/.test(s.charAt(1))) return { ok: false, error: { code: 'invalid', field: 'legCount' } };
  const legCount = Number(s.charAt(1));
  const from = s.slice(30, 33);
  const to = s.slice(33, 36);
  if (!isIata(from)) return { ok: false, error: { code: 'invalid', field: 'from' } };
  if (!isIata(to)) return { ok: false, error: { code: 'invalid', field: 'to' } };
  const carrier = s.slice(36, 39).trim();
  const flightNumber = s.slice(39, 44).replace(/\s+/g, '');
  if (!/^[A-Z0-9]{2}$/.test(carrier)) return { ok: false, error: { code: 'invalid', field: 'carrier' } };
  if (!parseFlightNumber(`${carrier}${flightNumber}`)) {
    return { ok: false, error: { code: 'invalid', field: 'flightNumber' } };
  }
  const julian = s.slice(44, 47);
  const dayOfYear = Number(julian);
  if (!/^[0-9]{3}$/.test(julian) || dayOfYear < 1 || dayOfYear > 366) {
    return { ok: false, error: { code: 'invalid', field: 'dayOfYear' } };
  }
  const variableSize = s.slice(58, 60);
  if (!/^[0-9A-F]{2}$/.test(variableSize)) return { ok: false, error: { code: 'invalid', field: 'variableSize' } };
  // The first leg's conditional/airline section must be fully present; later legs are not read.
  if (s.length < FIXED_LENGTH + Number.parseInt(variableSize, 16)) return { ok: false, error: { code: 'truncated' } };
  const date = resolveFlightDate(dayOfYear, nowMs);
  if (!date) return { ok: false, error: { code: 'invalid', field: 'dayOfYear' } };

  return {
    ok: true,
    pass: {
      passengerName: s.slice(2, 22).trim(),
      pnr: s.slice(23, 30).trim(),
      from,
      to,
      carrier,
      flightNumber,
      dayOfYear,
      date,
      compartment: s.slice(47, 48).trim(),
      seat: s.slice(48, 52).trim(),
      status: s.slice(57, 58).trim(),
      legCount,
    },
  };
}
