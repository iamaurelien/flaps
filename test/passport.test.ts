import { describe, expect, it } from 'vitest';
import { seedFakeFlights } from '../src/mock/seed.ts';
import { computePassportStats } from '../src/shared/passport.ts';
import { buildYearMap } from '../src/shared/passportMap.ts';
import { buildTestEnv, createSessionCookie, get, NOW_MS } from './helpers.ts';

async function seededEnv() {
  const env = buildTestEnv();
  const cookie = createSessionCookie(env.db, env.store);
  await seedFakeFlights(env.repo, env.airports, new Date(NOW_MS));
  return { ...env, cookie };
}

describe('passeport : valeurs exactes sur le jeu de 12 vols de J2 (critère J7)', () => {
  it('km, heures, pays, compagnies et années écrits en dur', async () => {
    const { repo } = await seededEnv();
    const stats = computePassportStats(repo.list());
    // 11 vols pris en compte (AF6204 annulé compté à part), déroutement IB6251 compté vers BOS
    expect(stats.flightCount).toBe(11);
    expect(stats.cancelledCount).toBe(1);
    // somme des orthodromiques haversine, arrondie au 0,1 km (±0,5 % : 70 645,4 … 71 357,7)
    expect(stats.totalKm).toBe(71001.7);
    expect(Math.abs(stats.totalKm - 71001.7) / 71001.7).toBeLessThan(0.005);
    // départ→arrivée réels ou prévus : 5 688 min = 94 h 48
    expect(stats.flightMs).toBe(341_280_000);
    expect(stats.countries).toEqual(['AU', 'CH', 'DE', 'ES', 'FR', 'GB', 'NZ', 'PT', 'SG', 'US']);
    expect(stats.airlines).toEqual([
      { iata: 'AA', name: 'American Airlines', flights: 1 },
      { iata: 'AF', name: 'Air France', flights: 2 },
      { iata: 'BA', name: 'British Airways', flights: 1 },
      { iata: 'IB', name: 'Iberia', flights: 1 },
      { iata: 'LH', name: 'Lufthansa', flights: 1 },
      { iata: 'LX', name: 'SWISS', flights: 1 },
      { iata: 'NZ', name: 'Air New Zealand', flights: 1 },
      { iata: 'QF', name: 'Qantas', flights: 1 },
      { iata: 'SQ', name: 'Singapore Airlines', flights: 1 },
      { iata: 'UA', name: 'United Airlines', flights: 1 },
    ]);
    expect(stats.years).toEqual([2026]);
  });

  it('carte annuelle 2026 : 11 arcs, aéroports dédupliqués, antimeridien découpé (AKL→HNL)', async () => {
    const { repo } = await seededEnv();
    const map = buildYearMap(repo.list(), 2026);
    expect(map.flightCount).toBe(11);
    expect(map.arcs.length).toBe(11);
    expect(map.totalKm).toBe(71001.7);
    const nz10 = map.arcs.find((a) => a.flightNumber === 'NZ10');
    expect(nz10?.segments.length).toBeGreaterThanOrEqual(2); // AKL→HNL coupe l'antiméridien
    const iatas = map.airports.map((a) => a.iata);
    expect(new Set(iatas).size).toBe(iatas.length);
    expect(iatas).toContain('BOS'); // déroutement IB6251
    // CDG desservi 4 fois : AF1234, BA303, AF1680 au départ, UA57 à l'arrivée
    expect(map.airports.find((a) => a.iata === 'CDG')?.flights).toBe(4);
  });
});

describe('GET /api/passport.ics (critère J7)', () => {
  it('returns 401 without a session', async () => {
    const { app } = buildTestEnv();
    expect((await app.request(get('/api/passport.ics'))).status).toBe(401);
  });

  it('serves a valid CRLF text/calendar with one VEVENT per flight and stable UIDs', async () => {
    const { app, cookie } = await seededEnv();
    const res = await app.request(get('/api/passport.ics', cookie));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/calendar; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="flaps-vols.ics"');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const ics = await res.text();

    // CRLF partout, terminaison CRLF, lignes pliées à 75 octets
    expect(/[^\r]\n/.test(ics)).toBe(false);
    expect(ics.endsWith('\r\n')).toBe(true);
    const encoder = new TextEncoder();
    for (const line of ics.split('\r\n')) {
      if (line) expect(encoder.encode(line).length).toBeLessThanOrEqual(75);
    }

    // dépliage puis champs obligatoires
    const logical: string[] = [];
    for (const line of ics.split('\r\n')) {
      if (line === '') continue;
      if (line.startsWith(' ')) logical[logical.length - 1] += line.slice(1);
      else logical.push(line);
    }
    expect(logical[0]).toBe('BEGIN:VCALENDAR');
    expect(logical[logical.length - 1]).toBe('END:VCALENDAR');
    expect(logical).toContain('VERSION:2.0');
    const events = logical.join('\n').match(/BEGIN:VEVENT/g)?.length ?? 0;
    expect(events).toBe(12); // les 12 vols, annulés compris (STATUS:CANCELLED)
    const blocks = logical.join('\n').split('BEGIN:VEVENT').slice(1);
    for (const block of blocks) {
      for (const name of ['UID', 'DTSTAMP', 'DTSTART', 'DTEND', 'SUMMARY', 'LOCATION']) {
        expect(block).toContain(`${name}:`);
      }
      expect(block).toMatch(/DTSTART:\d{8}T\d{6}Z/);
      expect(block).toMatch(/DTEND:\d{8}T\d{6}Z/);
      expect(block).toMatch(/DTSTAMP:\d{8}T\d{6}Z/);
    }
    expect(blocks.join('\n')).toContain('STATUS:CANCELLED'); // AF6204
    expect(blocks.join('\n')).toContain('SUMMARY:AF1234 CDG → JFK');
    // la virgule du nom de ville de CDG est échappée (RFC 5545)
    expect(blocks.join('\n')).toContain('LOCATION:Charles de Gaulle International Airport\\, Paris');
    // aucun nom de compagnie ni position live dans l'export
    expect(ics).not.toContain('Air France');
    expect(ics).not.toContain('36000');

    // UID stables entre deux exports (même vol → même UID)
    const res2 = await app.request(get('/api/passport.ics', cookie));
    const ics2 = await res2.text();
    const uids = (s: string) => [...s.matchAll(/^UID:(.+)$/gm)].map((m) => m[1] ?? '');
    expect(uids(ics2)).toEqual(uids(ics));
    expect(uids(ics).length).toBe(12);
    expect(uids(ics).every((u) => u.endsWith('@flaps'))).toBe(true);

    // fuseaux : AF1234 décolle CDG 11:00 heure de Paris (UTC+2 en juin 2026) → 09:00Z,
    // atterrit JFK 13:00 heure de New York (UTC−4) → 17:00Z ; le vol actif a son départ réel à +25 min
    expect(ics).toContain('DTSTART:20260615T092500Z'); // AF1234, départ réel 11:25 locale
    expect(ics).toContain('DTEND:20260615T170000Z');
    expect(ics).toContain('SUMMARY:UA57 EWR → CDG');
    expect(ics).toContain('DTSTART:20260615T220000Z'); // 18:00 America/New_York = 22:00Z
  });
});
