import { describe, expect, it } from 'vitest';
import type { AirportRef, Flight } from './flights.ts';
import { buildIcsCalendar, escapeIcsText, foldIcsLine, formatIcsUtc } from './ical.ts';

/* Parseur de test local (le parseur partagé de la route HTTP est dans test/ics-parse.ts). */

interface ParsedProperty {
  name: string;
  value: string;
}

interface ParsedEvent {
  props: ParsedProperty[];
}

const encoder = new TextEncoder();

function parseIcs(ics: string): { calendar: ParsedProperty[]; events: ParsedEvent[] } {
  if (/[^\r]\n/.test(ics)) throw new Error('LF isolé : CRLF uniquement');
  const physical = ics.split('\r\n');
  if (physical[physical.length - 1] !== '') throw new Error('CRLF final manquant');
  physical.pop();
  for (const line of physical) {
    if (line && encoder.encode(line).length > 75) throw new Error(`ligne > 75 octets: ${line.slice(0, 40)}`);
  }
  const logical: string[] = [];
  for (const line of physical) {
    if (line.startsWith(' ') && logical.length > 0) logical[logical.length - 1] += line.slice(1);
    else logical.push(line);
  }
  const calendar: ParsedProperty[] = [];
  const events: ParsedEvent[] = [];
  let current: ParsedEvent | null = null;
  for (const line of logical) {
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
    const p = { name: propName, value };
    if (current) current.props.push(p);
    else calendar.push(p);
  }
  return { calendar, events };
}

function unescapeIcs(value: string): string {
  return value.replace(/\\(.)/g, (_, ch: string) => (ch === 'n' || ch === 'N' ? '\n' : ch));
}

function prop(ev: ParsedEvent | ParsedProperty[] | undefined, name: string): string {
  const props = Array.isArray(ev) ? ev : ev?.props;
  if (!props) throw new Error('événement manquant');
  const found = props.find((p) => p.name === name);
  if (!found) throw new Error(`propriété manquante: ${name}`);
  return found.value;
}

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

describe('escapeIcsText & foldIcsLine & formatIcsUtc', () => {
  it('escapes backslash, semicolon, comma and newlines (RFC 5545 §3.3.11)', () => {
    expect(escapeIcsText('a\\b;c,d\ne')).toBe('a\\\\b\\;c\\,d\\ne');
  });

  it('folds to 75 UTF-8 octets per physical line without splitting a multibyte char', () => {
    const encoder = new TextEncoder();
    const long = `LOCATION:${'é'.repeat(200)}`;
    const folded = foldIcsLine(long);
    expect(folded.length).toBeGreaterThan(1);
    for (const part of folded) expect(encoder.encode(part).length).toBeLessThanOrEqual(75);
    expect(folded.slice(1).every((p) => p.startsWith(' '))).toBe(true);
    const reassembled =
      folded[0] +
      folded
        .slice(1)
        .map((p) => p.slice(1))
        .join('');
    expect(reassembled).toBe(long);
  });

  it('never folds between a backslash and the escaped character', () => {
    // 74 octets remplis, puis la séquence d'échappement '\,' tombe à cheval sur la limite de 75
    const line = `${'X'.repeat(74)}\\,`;
    const folded = foldIcsLine(line);
    expect(folded.length).toBeGreaterThan(1);
    for (const part of folded.slice(0, -1)) {
      const run = /\\*$/.exec(part)?.[0].length ?? 0;
      expect(run % 2).toBe(0); // un '\' isolé en fin de partie = séquence d'échappement coupée
    }
    // le dépliage reconstitue la ligne exacte
    expect(
      folded[0] +
        folded
          .slice(1)
          .map((p) => p.slice(1))
          .join(''),
    ).toBe(line);
    // cas concret : aucune ligne physique du calendrier ne se termine par un '\' isolé
    const cdg = makeFlight({ id: 'AF1234', flightNumber: 'AF1234' });
    const ics = buildIcsCalendar([cdg], Date.parse('2026-06-20T08:00:00.000Z'));
    for (const physical of ics.split('\r\n')) {
      if (!physical) continue;
      const run = /\\*$/.exec(physical)?.[0].length ?? 0;
      expect(run % 2).toBe(0);
    }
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
    const { calendar, events } = parseIcs(ics); // lève si LF isolé, ligne > 75 octets ou CRLF final manquant
    expect(prop(calendar, 'VERSION')).toBe('2.0');
    expect(prop(calendar, 'X-WR-CALNAME')).toContain('Flaps');
    expect(calendar.some((p) => p.name === 'PRODID')).toBe(true);
    expect(prop(calendar, 'BEGIN')).toBe('VCALENDAR');
    expect(events.length).toBe(3);
    expect(events.map((e) => prop(e, 'UID'))).toEqual(['a-first@flaps', 'b-second@flaps', 'c-cancelled@flaps']);
    for (const ev of events) {
      expect(prop(ev, 'TRANSP')).toBe('OPAQUE');
      expect(prop(ev, 'SEQUENCE')).toBe('0');
    }
  });

  it('emits required VEVENT fields in UTC with stable UIDs and escaped text', () => {
    const flight = makeFlight({ id: 'af1234', flightNumber: 'AF1234' });
    const { events } = parseIcs(buildIcsCalendar([flight], NOW));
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
    expect(prop(parseIcs(buildIcsCalendar([flight], NOW + 60_000)).events[0], 'UID')).toBe('af1234@flaps');
  });

  it('adds the observed delay to DTEND when there is no actual arrival (active flight)', () => {
    // AF1234 : départ réel 09:25Z (+25 min), arrivée prévue 17:00Z + retard 25 min → DTEND 17:25Z, durée 8 h
    const active = makeFlight({
      id: 'af1234',
      flightNumber: 'AF1234',
      status: 'active',
      actualDeparture: '2026-06-15T09:25:00.000Z',
      delayMinutes: 25,
    });
    const { events } = parseIcs(buildIcsCalendar([active], NOW));
    expect(prop(events[0], 'DTSTART')).toBe('20260615T092500Z');
    expect(prop(events[0], 'DTEND')).toBe('20260615T172500Z');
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
    const { events } = parseIcs(buildIcsCalendar([flight, cancelled], NOW));
    // tri par DTSTART : le vol annulé (09:00Z prévu) avant le vol landed (09:33Z réel)
    expect(events.map((e) => prop(e, 'DTSTART'))).toEqual(['20260615T090000Z', '20260615T093300Z']);
    expect(events[0]?.props.some((p) => p.name === 'STATUS' && p.value === 'CANCELLED')).toBe(true);
    expect(prop(events[1], 'DTEND')).toBe('20260615T104800Z');
  });

  it('folds long lines and the parser unfolds them back to the original value', () => {
    const encoder = new TextEncoder();
    const longName = 'Aéroport International Très Long Avec Un Nom interminable ' + 'x'.repeat(120);
    const flight = makeFlight({ id: 'f-long', origin: ap('XYZ', longName, 'Ville, Province; Région\\Test') });
    const ics = buildIcsCalendar([flight], NOW);
    for (const line of ics.split('\r\n')) {
      if (line) expect(encoder.encode(line).length).toBeLessThanOrEqual(75);
    }
    const { events } = parseIcs(ics);
    expect(unescapeIcs(prop(events[0], 'LOCATION'))).toBe(`${longName}, Ville, Province; Région\\Test`);
  });

  it('never leaks anything beyond the flight (no airline name, no trip, no live position)', () => {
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
