const FLIGHT_NUMBER_RE = /^([A-Z0-9]{2})0*(\d{1,4})([A-Z]?)$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const IATA_RE = /^[A-Z]{3}$/;
const UUID_RE = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

export function parseFlightNumber(raw: string): string | null {
  const match = FLIGHT_NUMBER_RE.exec(raw.trim().toUpperCase().replace(/\s+/g, ''));
  const prefix = match?.[1];
  if (!match || !prefix || !/[A-Z]/.test(prefix)) return null;
  return `${prefix}${match[2]}${match[3]}`;
}

export function isCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [y, mo, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

export function isFlightDate(value: string, nowMs: number = Date.now()): boolean {
  if (!isCalendarDate(value)) return false;
  const year = Number(value.slice(0, 4));
  return year >= 1970 && year <= new Date(nowMs).getUTCFullYear() + 2;
}

export function isTime(value: string): boolean {
  return TIME_RE.test(value);
}

export function isIata(value: string): boolean {
  return IATA_RE.test(value);
}

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

export type FlightMetaKind = 'terminal' | 'gate' | 'aircraft' | 'registration';

const META_RULES: Record<FlightMetaKind, { re: RegExp; uppercase: boolean }> = {
  terminal: { re: /^[A-Z0-9][A-Z0-9\s-]{0,15}$/, uppercase: true },
  gate: { re: /^[A-Z0-9][A-Z0-9\s-]{0,15}$/, uppercase: true },
  registration: { re: /^[A-Z0-9][A-Z0-9-]{1,15}$/, uppercase: true },
  aircraft: { re: /^[\p{L}\p{N}][\p{L}\p{N}\s./-]{0,39}$/u, uppercase: false },
};

export type OptionalMetaResult = { ok: true; value: string | null } | { ok: false };

/** Validates an optional flight metadata field (empty/null/undefined => null, invalid type or format => ok: false). */
export function parseOptionalMeta(raw: unknown, kind: FlightMetaKind): OptionalMetaResult {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== 'string') return { ok: false };
  const rule = META_RULES[kind];
  const normalized = raw.trim().replace(/\s+/g, ' ');
  if (normalized === '') return { ok: true, value: null };
  const candidate = rule.uppercase ? normalized.toUpperCase() : normalized;
  return rule.re.test(candidate) ? { ok: true, value: candidate } : { ok: false };
}
