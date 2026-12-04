import { describe, expect, it } from 'vitest';
import type { AirportRef, Flight } from './flights.ts';
import { buildIcsCalendar, escapeIcsText, foldIcsLine, formatIcsUtc } from './ical.ts';

function ap(iata: string, name: string, city: string, country = 'FR'): AirportRef {
  return { iata, icao: iata, name, city, country, lat: 49.01, lon: 2.55, tz: 'Europe/Paris' };
}

function makeFlight(overrides: Partial<Flight> & { id: string }): Flight {
  return {
    tripId: null,
    flightNumber: overrides.id,
    airline: { iata: 'AF', name: 'Air France' },
    flightDate: '2026-06-15',
    origin: ap('CDG', 'Charles de Gaulle International Airport', "Paris (Roissy-en-France, Val-d'Oise)"),
    destination: ap('JFK', 'John F. Kennedy International Airport', 'New York', 'US'),
    divertedTo: null,
    scheduledDeparture: '2026-06-15T09:00:00.000Z',
    scheduledArrival: '2026-06-15T17:00:00.000Z',
    actualDeparture: null,
    actualArrival: null,
    delayMinutes: 0,
    status: 'scheduled',
    source: 'fake',
    distanceKm: 5834,
    arrivalDayOffset: 0,
    live: null,
    ...overrides,
  };
}

/* --- Parseur indépendant utilisé uniquement par les tests (dépliage, CRLF, champs, échappement) --- */

interface ParsedProperty {
  name: string;
  value: string;
}

interface ParsedEvent {
  props: ParsedProperty[];
}

const encoder = new TextEncoder();

function unfold(ics: string): string[] {
  // découpe sur CRLF uniquement, puis retire les suites (ligne commençant par un espace)
  const physical = ics.split('\r\n');
  if (physical[physical.length - 1] !== '') throw new Error('le fichier doit se terminer par CRLF');
  physical.pop();
  const logical: string[] = [];
  for (const line of physical) {
    if (line.startsWith(' ') && logical.length > 0) {
      logical[logical.length - 1] += line.slice(1);
    } else {
      logical.push(line);
    }
  }
  return logical;
}

function unescapeIcs(value: string): string {
  return value.replace(/\\(.)/g, (_, ch: string) => {
    if (ch === 'n' || ch === 'N') return '\n';
    return ch;
  });
}

function parse(ics: string): { calendar: ParsedProperty[]; events: ParsedEvent[] } {
  const lines = unfold(ics);
  const calendar: ParsedProperty[] = [];
  const events: ParsedEvent[] = [];
  let current: ParsedEvent | null = null;
  for (const line of lines) {
    const sep = line.indexOf(':');
    if (sep < 0) throw new Error(`ligne sans ':' : ${line}`);
    const propName = line.slice(0, sep);
    const value = line.slice(sep + 1);
    if (propName === 'BEGIN' && value === 'VEVENT') {
      current = { props: [] };
      continue;
    }
    if (propName === 'END' && value === 'VEVENT') {
      if (!current) throw new Error('END:VEVENT sans BEGIN');
      events.push(current);
      current = null;
      continue;
    }
    const prop = { name: propName, value };
    if (current) current.props.push(prop);
    else calendar.push(prop);
  }
  return { calendar, events };
}

const prop = (ev: ParsedEvent | undefined, name: string): string => {
  if (!ev) throw new Error('événement manquant');
  const found = ev.props.find((p) => p.name === name);
  if (!found) throw new Error(`propriété manquante: ${name}`);
  return found.value;
};

describe('escapeIcsText & foldIcsLine & formatIcsUtc', () => {
  it('escapes backslash, semicolon, comma and newlines (RFC 5545 §3.3.11)', () => {
    expect(escapeIcsText('a\\b;c,d\ne')).toBe('a\\\\b\\;c\\,d\\ne');
  });

  it('folds to 75 UTF-8 octets per physical line without splitting a multibyte char', () => {
    const long = `LOCATION:${'é'.repeat(200)}`;
    const folded = foldIcsLine(long);
    expect(folded.length).toBeGreaterThan(1);
    for (const part of folded) expect(encoder.encode(part).length).toBeLessThanOrEqual(75);
    expect(folded.slice(1).every((p) => p.startsWith(' '))).toBe(true);
    // la reconstitution (sans l'espace de continuation) redonne la ligne d'origine, sans couper de caractère
    const reassembled =
      folded[0] +
      folded
        .slice(1)
        .map((p) => p.slice(1))
        .join('');
    expect(reassembled).toBe(long);
    const octets = folded.reduce((n, p) => n + encoder.encode(p).length, 0);
    expect(octets).toBe(encoder.encode(long).length + (folded.length - 1));
  });

  it('keeps short lines untouched', () => {
    expect(foldIcsLine('SUMMARY:AF1234 CDG → JFK')).toEqual(['SUMMARY:AF1234 CDG → JFK']);
  });

  it('formats UTC instants as YYYYMMDDTHHMMSSZ', () => {
    expect(formatIcsUtc(Date.parse('2026-06-15T09:05:03.000Z'))).toBe('20260615T090503Z');
  });
});

describe('buildIcsCalendar', () => {
  const NOW = Date.parse('2026-06-20T08:00:00.000Z');

  it('produces CRLF-only lines, a valid VCALENDAR and one VEVENT per flight sorted by DTSTART', () => {
    const flights = [
      makeFlight({ id: 'b-second', flightNumber: 'LH400', scheduledDeparture: '2026-06-16T10:00:00.000Z' }),
      makeFlight({ id: 'a-first', flightNumber: 'AF1234' }),
      makeFlight({
        id: 'c-cancelled',
        flightNumber: 'AF6204',
        status: 'cancelled',
        scheduledDeparture: '2026-06-17T10:00:00.000Z',
      }),
    ];
    const ics = buildIcsCalendar(flights, NOW);
    expect(ics.endsWith('\r\n')).toBe(true);
    expect(/[^\r]\n/.test(ics)).toBe(false); // aucun LF isolé : CRLF partout
    for (const line of ics.split('\r\n')) {
      if (line) expect(encoder.encode(line).length).toBeLessThanOrEqual(75);
    }
    const { calendar, events } = parse(ics);
    expect(prop({ props: calendar }, 'VERSION')).toBe('2.0');
    expect(calendar.some((p) => p.name === 'PRODID')).toBe(true);
    expect(unescapeIcs(prop({ props: calendar }, 'BEGIN'))).toBe('VCALENDAR');
    expect(events.length).toBe(3);
    expect(events.map((e) => prop(e, 'UID'))).toEqual(['a-first@flaps', 'b-second@flaps', 'c-cancelled@flaps']);
  });

  it('emits required VEVENT fields in UTC with stable UIDs and escaped text', () => {
    const flight = makeFlight({ id: 'af1234', flightNumber: 'AF1234' });
    const ics = buildIcsCalendar([flight], NOW);
    const { events } = parse(ics);
    expect(events.length).toBe(1);
    const ev = events[0];
    // 2026-06-15 09:00 UTC = 11:00 à Paris (UTC+2 en juin) ; 17:00 UTC = 13:00 à New York (UTC−4)
    expect(prop(ev, 'DTSTART')).toBe('20260615T090000Z');
    expect(prop(ev, 'DTEND')).toBe('20260615T170000Z');
    expect(prop(ev, 'DTSTAMP')).toBe('20260620T080000Z');
    expect(prop(ev, 'UID')).toBe('af1234@flaps');
    expect(prop(ev, 'SUMMARY')).toBe('AF1234 CDG → JFK');
    // la virgule de la ville est échappée, et le parseur la restaure
    expect(prop(ev, 'LOCATION')).toBe(
      "Charles de Gaulle International Airport\\, Paris (Roissy-en-France\\, Val-d'Oise)",
    );
    expect(unescapeIcs(prop(ev, 'LOCATION'))).toBe(
      "Charles de Gaulle International Airport, Paris (Roissy-en-France, Val-d'Oise)",
    );
    // UID stable entre deux exports
    expect(prop(parse(buildIcsCalendar([flight], NOW + 60_000)).events[0], 'UID')).toBe('af1234@flaps');
  });

  it('uses actual times when they exist and marks cancelled flights', () => {
    const flight = makeFlight({
      id: 'ba303',
      flightNumber: 'BA303',
      status: 'landed',
      actualDeparture: '2026-06-15T09:33:00.000Z',
      actualArrival: '2026-06-15T10:48:00.000Z',
      delayMinutes: 3,
    });
    const cancelled = makeFlight({ id: 'af6204', flightNumber: 'AF6204', status: 'cancelled' });
    const { events } = parse(buildIcsCalendar([flight, cancelled], NOW));
    // tri par DTSTART : le vol annulé (09:00Z prévu) avant le vol landed (09:33Z réel)
    expect(events.map((e) => prop(e, 'DTSTART'))).toEqual(['20260615T090000Z', '20260615T093300Z']);
    expect(events[0]?.props.some((p) => p.name === 'STATUS' && p.value === 'CANCELLED')).toBe(true);
    expect(prop(events[1], 'DTEND')).toBe('20260615T104800Z');
  });

  it('folds long lines and the parser unfolds them back to the original value', () => {
    const longName = 'Aéroport International Très Long Avec Un Nom interminable ' + 'x'.repeat(120);
    const flight = makeFlight({ id: 'f-long', origin: ap('XYZ', longName, 'Ville, Province; Région\\Test') });
    const ics = buildIcsCalendar([flight], NOW);
    for (const line of ics.split('\r\n')) {
      if (line) expect(encoder.encode(line).length).toBeLessThanOrEqual(75);
    }
    const { events } = parse(ics);
    expect(unescapeIcs(prop(events[0], 'LOCATION'))).toBe(`${longName}, Ville, Province; Région\\Test`);
  });

  it('flightToIcsLines never leaks anything beyond the flight (no airline name, no trip, no live position)', () => {
    const flight = makeFlight({
      id: 'f1',
      tripId: 'trip-secret',
      airline: { iata: 'AF', name: 'Air France' },
      live: {
        lat: 49.42,
        lon: -32.15,
        altitudeFt: 36000,
        groundSpeedKt: 485,
        headingDeg: 282,
        observedAt: '2026-06-15T11:00:00.000Z',
        source: 'adsblol',
      },
    });
    const ics = buildIcsCalendar([flight], NOW);
    expect(ics).not.toContain('Air France');
    expect(ics).not.toContain('trip-secret');
    expect(ics).not.toContain('36000');
    expect(ics).not.toContain('adsblol');
  });
});
