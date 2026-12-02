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
