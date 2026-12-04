import type { Flight } from './flights.ts';
import { flightArrivalMs, flightDepartureMs, flightEndPoint } from './passport.ts';

/** Export iCalendar (RFC 5545) du carnet de vol : un VEVENT par vol, en UTC, sans donnée perso au-delà du vol (UID stable dérivé de l'id interne du vol). */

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
 * Plie à 75 octets (UTF-8) : chaque suite commence par une espace (marqueur RFC 5545), aucun
 * caractère multioctet ni aucune séquence d'échappement (`\` + caractère) n'est coupé.
 * Parties prêtes à être jointes par CRLF.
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
      // ne jamais couper entre un '\' de début d'échappement et le caractère échappé
      let cut = current.length;
      while (cut > 0 && current[cut - 1] === '\\') cut -= 1;
      if ((current.length - cut) % 2 === 1) {
        parts.push(current.slice(0, cut));
        current = `${current.slice(cut)}${ch}`;
      } else {
        parts.push(current);
        current = ch;
      }
      currentBytes = octets(current);
      budget = 74; // l'espace de continuation compte dans les 75 octets
      continue;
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

/**
 * Calendrier complet, CRLF partout, trié par DTSTART. Horaires réels quand ils existent ; sinon
 * prévus, avec l'arrivée décalée du retard constaté (même règle que `flightArrivalMs`), donc un
 * vol en cours a un DTEND estimé cohérent avec sa durée. Vol annulé : STATUS:CANCELLED.
 */
export function buildIcsCalendar(flights: readonly Flight[], nowMs: number): string {
  const sorted = [...flights].sort((a, b) => flightDepartureMs(a) - flightDepartureMs(b) || a.id.localeCompare(b.id));
  const raw: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Flaps//Carnet de vol//FR',
    'CALSCALE:GREGORIAN',
    'X-WR-CALNAME:Flaps — carnet de vol',
  ];
  for (const flight of sorted) {
    const end = flightEndPoint(flight);
    const props: Array<[string, string]> = [
      ['UID', `${flight.id}@flaps`],
      ['DTSTAMP', formatIcsUtc(nowMs)],
      ['DTSTART', formatIcsUtc(flightDepartureMs(flight))],
      ['DTEND', formatIcsUtc(flightArrivalMs(flight))],
      ['SUMMARY', escapeIcsText(`${flight.flightNumber} ${flight.origin.iata} → ${end.iata}`)],
      ['LOCATION', escapeIcsText(`${flight.origin.name}, ${flight.origin.city}`)],
      ['TRANSP', 'OPAQUE'],
      ['SEQUENCE', '0'],
      ...(flight.status === 'cancelled' ? ([['STATUS', 'CANCELLED']] as Array<[string, string]>) : []),
    ];
    raw.push('BEGIN:VEVENT', ...props.map(([n, v]) => `${n}:${v}`), 'END:VEVENT');
  }
  raw.push('END:VCALENDAR');
  return raw.flatMap((line) => foldIcsLine(line)).join(ICS_CRLF) + ICS_CRLF;
}
