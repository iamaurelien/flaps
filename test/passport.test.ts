import { describe, expect, it } from 'vitest';
import { seedFakeFlights } from '../src/mock/seed.ts';
import type { Flight } from '../src/shared/flights.ts';
import { haversineKm } from '../src/shared/geo.ts';
import { computePassportStats, flightRouteKm } from '../src/shared/passport.ts';
import { buildYearMap, layoutCoversPoint, projectPoint, shareImageLayout } from '../src/shared/passportMap.ts';
import { buildTestEnv, createSessionCookie, get, NOW_MS } from './helpers.ts';
import { parseIcs, prop, unescapeIcs } from './ics-parse.ts';

async function seededEnv() {
  const env = buildTestEnv();
  const cookie = createSessionCookie(env.db, env.store);
  await seedFakeFlights(env.repo, env.airports, new Date(NOW_MS));
  return { ...env, cookie };
}

describe('passeport : valeurs exactes sur le jeu de 12 vols de J2 (critère J7)', () => {
  it('ne compte que les vols effectués (landed/diverted) : 5 vols, valeurs écrites en dur', async () => {
    const { repo } = await seededEnv();
    const stats = computePassportStats(repo.list());
    // 5 vols volés (BA303, AA1, IB6251 dérouté vers BOS, SQ322, QF9) ; 1 actif et 1 annulé à part ; 5 programmés exclus
    expect(stats.flightCount).toBe(5);
    expect(stats.activeCount).toBe(1);
    expect(stats.cancelledCount).toBe(1);
    expect(stats.unlocalizedCount).toBe(0);
    // somme des orthodromiques des 5 vols effectués, arrondie au 0,1 km
    expect(stats.totalKm).toBe(35186.1);
    // départ→arrivée réels : 2 828 min = 47 h 08
    expect(stats.flightMs).toBe(169_680_000);
    expect(stats.countries).toEqual(['AU', 'ES', 'FR', 'GB', 'SG', 'US']);
    expect(stats.airlines).toEqual([
      { iata: 'AA', name: 'American Airlines', flights: 1 },
      { iata: 'BA', name: 'British Airways', flights: 1 },
      { iata: 'IB', name: 'Iberia', flights: 1 },
      { iata: 'QF', name: 'Qantas', flights: 1 },
      { iata: 'SQ', name: 'Singapore Airlines', flights: 1 },
    ]);
    expect(stats.years).toEqual([2026]);
  });

  it('distances vérifiées contre des références publiées indépendantes (±0,5 %), pas contre le code', async () => {
    // références : great-circle CDG-JFK ≈ 5 837 km, JFK-LAX ≈ 3 974 km, SIN-LHR ≈ 10 883 km,
    // PER-LHR ≈ 14 508 km, MAD-BOS ≈ 5 473 km (distances orthodromiques de référence)
    const refs: Array<[string, [number, number], [number, number], number]> = [
      ['CDG-JFK', [49.009, 2.5541], [40.6394, -73.7793], 5837],
      ['JFK-LAX', [40.6394, -73.7793], [33.9425, -118.408], 3974],
      ['SIN-LHR', [1.3502, 103.994], [51.4707, -0.4599], 10883],
      ['PER-LHR', [-31.9403, 115.967], [51.4707, -0.4599], 14508],
      ['MAD-BOS', [40.4934, -3.5722], [42.362, -71.0079], 5473],
    ];
    for (const [name, a, b, ref] of refs) {
      const km = haversineKm(a[0], a[1], b[0], b[1]);
      expect(Math.abs(km - ref) / ref, `${name}: ${km.toFixed(1)} vs réf ${ref}`).toBeLessThan(0.005);
    }
    // et flightRouteKm suit haversineKm sur un vol réel du jeu (QF9 PER→LHR)
    const { repo } = await seededEnv();
    const qf9 = repo.list().find((f: Flight) => f.flightNumber === 'QF9');
    expect(qf9 ? flightRouteKm(qf9) : Number.NaN).toBeCloseTo(14508.2, 1);
  });

  it('carte annuelle 2026 : 5 arcs volés, 8 aéroports, aucun point hors de la zone visible de l’image', async () => {
    const { repo } = await seededEnv();
    const map = buildYearMap(repo.list(), 2026);
    expect(map.flightCount).toBe(5);
    expect(map.arcs.length).toBe(5);
    expect(map.totalKm).toBe(35186.1);
    expect(map.airports.map((a) => a.iata).sort()).toEqual(['BOS', 'CDG', 'JFK', 'LAX', 'LHR', 'MAD', 'PER', 'SIN']);
    expect(map.airports.find((a) => a.iata === 'CDG')?.flights).toBe(1); // BA303
    // NZ10 (AKL→HNL, programmé) n'est plus sur la carte ; l'antiméridien reste couvert par le test unitaire
    expect(map.arcs.some((a) => a.flightNumber === 'NZ10')).toBe(false);
    // image de partage : chaque point de la carte (arcs + aéroports) tombe dans le clip
    const layout = shareImageLayout(3);
    const akl = projectPoint(174.7863, -37.012); // AKL, à l'est de l'ancien clip
    expect(layoutCoversPoint(layout, akl)).toBe(true);
    for (const arc of map.arcs) {
      for (const segment of arc.segments) {
        for (const p of segment) expect(layoutCoversPoint(layout, p)).toBe(true);
      }
    }
    for (const airport of map.airports) expect(layoutCoversPoint(layout, airport)).toBe(true);
  });

  it('régression : un vol effectué vers un aéroport inconnu est exclu des totaux et compté à part', async () => {
    const { repo, airports } = await seededEnv();
    // insère un vol landed vers un IATA absent de l'index (le repo retombe sur country:'', lat:0, lon:0)
    const origin = airports.get('CDG');
    if (!origin) throw new Error('CDG absent de l’index');
    const unknown = { iata: 'ZZZ', icao: '', name: 'ZZZ', city: '', country: '', lat: 0, lon: 0, tz: 'UTC' };
    repo.insert({
      flightNumber: 'ZZ999',
      airlineIata: 'ZZ',
      airlineName: null,
      flightDate: '2026-06-15',
      origin,
      destination: unknown,
      divertedTo: null,
      schedDep: NOW_MS - 3_600_000,
      schedArr: NOW_MS - 1_800_000,
      actualDep: NOW_MS - 3_600_000,
      actualArr: NOW_MS - 1_800_000,
      delayMin: 0,
      status: 'landed',
      source: 'manual',
      tripId: null,
      arrivalDayOffset: 0,
    });
    const stats = computePassportStats(repo.list());
    expect(stats.flightCount).toBe(5); // inchangé : le vol non localisé n'entre pas dans les totaux
    expect(stats.unlocalizedCount).toBe(1);
    expect(stats.totalKm).toBe(35186.1); // pas de détour par le golfe de Guinée (0,0)
    expect(stats.countries).not.toContain(''); // pas de pays fantôme
    expect(stats.countries.length).toBe(6);
    expect(stats.airlines.some((a) => a.iata === 'ZZ')).toBe(false);
    const map = buildYearMap(repo.list(), 2026);
    expect(map.arcs.some((a) => a.flightNumber === 'ZZ999')).toBe(false); // pas d'arc vers (0,0)
    expect(map.airports.some((a) => a.iata === 'ZZZ')).toBe(false);
  });
});

describe('GET /api/passport.ics (critère J7)', () => {
  it('returns 401 without a session', async () => {
    const { app } = buildTestEnv();
    expect((await app.request(get('/api/passport.ics'))).status).toBe(401);
  });

  it('serves a valid CRLF text/calendar with one VEVENT per flight, stable UIDs, delay-aware DTEND', async () => {
    const { app, cookie } = await seededEnv();
    const res = await app.request(get('/api/passport.ics', cookie));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/calendar; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="flaps-vols.ics"');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const ics = await res.text();
    const { calendar, events } = parseIcs(ics); // lève si LF isolé, ligne > 75 octets, CRLF final manquant

    expect(prop(calendar, 'VERSION')).toBe('2.0');
    expect(prop(calendar, 'X-WR-CALNAME')).toContain('Flaps');
    expect(events.length).toBe(12); // les 12 vols, annulés compris (STATUS:CANCELLED)
    for (const ev of events) {
      for (const name of ['UID', 'DTSTAMP', 'DTSTART', 'DTEND', 'SUMMARY', 'LOCATION']) {
        expect(() => prop(ev, name)).not.toThrow();
      }
      expect(prop(ev, 'DTSTART')).toMatch(/^\d{8}T\d{6}Z$/);
      expect(prop(ev, 'DTEND')).toMatch(/^\d{8}T\d{6}Z$/);
      expect(prop(ev, 'TRANSP')).toBe('OPAQUE');
    }
    const cancelled = events.find((e) => prop(e, 'SUMMARY').includes('AF6204'));
    expect(cancelled?.props.some((p) => p.name === 'STATUS' && p.value === 'CANCELLED')).toBe(true);
    expect(events.map((e) => prop(e, 'SUMMARY'))).toContain('AF1234 CDG → JFK');

    // virgule échappée dans la ville de CDG, restaurée par le parseur
    const af1234 = events.find((e) => prop(e, 'UID') === 'fake-af1234@flaps');
    expect(prop(af1234, 'LOCATION')).toBe(
      "Charles de Gaulle International Airport\\, Paris (Roissy-en-France\\, Val-d'Oise)",
    );
    expect(unescapeIcs(prop(af1234, 'LOCATION'))).toContain("Paris (Roissy-en-France, Val-d'Oise)");

    // fuseaux + retard : AF1234 actif, départ réel 11:25 heure de Paris (UTC+2) → 09:25Z,
    // arrivée prévue 13:00 à New York (UTC−4) → 17:00Z + retard 25 min → DTEND 17:25Z (durée 8 h)
    expect(prop(af1234, 'DTSTART')).toBe('20260615T092500Z');
    expect(prop(af1234, 'DTEND')).toBe('20260615T172500Z');
    // UA57 programmé : 18:00 America/New_York (UTC−4) → 22:00Z, arrivée prévue +0 retard
    const ua57 = events.find((e) => prop(e, 'SUMMARY').includes('UA57'));
    expect(prop(ua57, 'DTSTART')).toBe('20260615T220000Z');
    expect(prop(ua57, 'DTEND')).toBe('20260616T053500Z'); // 07:35 le 16/06 à CDG (UTC+2 en juin)

    // aucun nom de compagnie ni position live dans l'export
    expect(ics).not.toContain('Air France');
    expect(ics).not.toContain('36000');

    // UID stables entre deux exports
    const ics2 = await (await app.request(get('/api/passport.ics', cookie))).text();
    const uids = (s: string) => parseIcs(s).events.map((e) => prop(e, 'UID'));
    expect(uids(ics2)).toEqual(uids(ics));
    expect(uids(ics).length).toBe(12);
    expect(uids(ics).every((u) => u.endsWith('@flaps'))).toBe(true);
  });
});
