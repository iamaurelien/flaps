import type { Flight } from './flights.ts';
import { flightEndPoint } from './passport.ts';

/**
 * Export iCalendar (RFC 5545) du carnet de vol : un VEVENT par vol, en UTC, sans aucune donnée
 * personnelle au-delà du vol (UID dérivé de l'identifiant interne du vol, stable entre exports).
 */

export const ICS_CRLF = '\r\n';

/** Échappement RFC 5545 §3.3.11 : barre oblique, point-virgule, virgule, retours à la ligne. */
export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n/g, '\\n')
    .replace(/\r/g, '\\n')
    .replace(/\n/g, '\\n');
}

const textEncoder = new TextEncoder();
const octets = (s: string): number => textEncoder.encode(s).length;

/**
 * Plie une ligne à 75 octets (UTF-8) : la première partie fait au plus 75 octets, chaque suite
 * commence par une espace (marqueur RFC 5545) suivie d'au plus 74 octets, donc 75 octets au total.
 * Aucun caractère multioctet n'est coupé. Les parties sont prêtes à être jointes par CRLF.
 */
export function foldIcsLine(line: string): string[] {
  if (octets(line) <= 75) return [line];
  const parts: string[] = [];
  let current = '';
  let currentBytes = 0;
  let budget = 75;
  for (const ch of line) {
    const bytes = octets(ch);
    if (currentBytes + bytes > budget) {
      parts.push(current);
      current = '';
      currentBytes = 0;
      budget = 74; // l'espace de continuation compte dans les 75 octets
    }
    current += ch;
    currentBytes += bytes;
  }
  if (current) parts.push(current);
  return parts.map((part, i) => (i === 0 ? part : ` ${part}`));
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** Instant UTC au format RFC 5545 §3.3.5 : `YYYYMMDDTHHMMSSZ`. */
export function formatIcsUtc(ms: number): string {
  const d = new Date(ms);
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
  );
}

export interface IcsEventLine {
  name: string;
  value: string;
}

/** Propriétés d'un VEVENT : UID stable, DTSTAMP, DTSTART/DTEND en UTC, SUMMARY et LOCATION échappés. */
export function flightToIcsLines(flight: Flight, nowMs: number): IcsEventLine[] {
  const end = flightEndPoint(flight);
  const dtstart = Date.parse(flight.actualDeparture ?? flight.scheduledDeparture);
  const dtend = Date.parse(flight.actualArrival ?? flight.scheduledArrival);
  const lines: IcsEventLine[] = [
    { name: 'UID', value: `${flight.id}@flaps` },
    { name: 'DTSTAMP', value: formatIcsUtc(nowMs) },
    { name: 'DTSTART', value: formatIcsUtc(dtstart) },
    { name: 'DTEND', value: formatIcsUtc(dtend) },
    { name: 'SUMMARY', value: escapeIcsText(`${flight.flightNumber} ${flight.origin.iata} → ${end.iata}`) },
    { name: 'LOCATION', value: escapeIcsText(`${flight.origin.name}, ${flight.origin.city}`) },
  ];
  if (flight.status === 'cancelled') lines.push({ name: 'STATUS', value: 'CANCELLED' });
  return lines;
}

/**
 * Calendrier complet, lignes séparées par CRLF et terminées par un CRLF final. Événements triés
 * par DTSTART. Les horaires sont les réels quand ils existent, les prévus sinon.
 */
export function buildIcsCalendar(flights: readonly Flight[], nowMs: number): string {
  const sorted = [...flights].sort((a, b) => {
    const da = Date.parse(a.actualDeparture ?? a.scheduledDeparture);
    const db = Date.parse(b.actualDeparture ?? b.scheduledDeparture);
    return da - db || a.id.localeCompare(b.id);
  });
  const raw: string[] = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Flaps//Carnet de vol//FR', 'CALSCALE:GREGORIAN'];
  for (const flight of sorted) {
    raw.push('BEGIN:VEVENT');
    for (const { name, value } of flightToIcsLines(flight, nowMs)) raw.push(`${name}:${value}`);
    raw.push('END:VEVENT');
  }
  raw.push('END:VCALENDAR');
  const folded = raw.flatMap((line) => foldIcsLine(line));
  return folded.join(ICS_CRLF) + ICS_CRLF;
}
