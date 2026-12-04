import { describe, expect, it } from 'vitest';
import type { AirportRef, Flight } from './flights.ts';
import { haversineKm } from './geo.ts';
import { buildYearMap, graticuleLines, MAP_HEIGHT, MAP_WIDTH, projectPoint } from './passportMap.ts';

function ap(iata: string, country: string, lat: number, lon: number): AirportRef {
  return { iata, icao: iata, name: iata, city: iata, country, lat, lon, tz: 'UTC' };
}

function makeFlight(overrides: Partial<Flight> & { id: string }): Flight {
  return {
    tripId: null,
    flightNumber: overrides.id,
    airline: { iata: 'AF', name: 'Air France' },
    flightDate: '2026-06-15',
    origin: ap('CDG', 'FR', 49.01, 2.55),
    destination: ap('JFK', 'US', 40.64, -73.78),
    divertedTo: null,
    scheduledDeparture: '2026-06-15T10:00:00.000Z',
    scheduledArrival: '2026-06-15T18:00:00.000Z',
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

describe('projectPoint', () => {
  it('maps lon/lat to the 360×180 drawing space', () => {
    expect(projectPoint(0, 0)).toEqual({ x: 180, y: 90 });
    expect(projectPoint(-180, 90)).toEqual({ x: 0, y: 0 });
    expect(projectPoint(180, -90)).toEqual({ x: MAP_WIDTH, y: MAP_HEIGHT });
  });
});

describe('buildYearMap', () => {
  it('builds one arc per non-cancelled flight of the year and dedupes airports with counts', () => {
    const flights = [
      makeFlight({ id: 'F1' }),
      makeFlight({ id: 'F2', origin: ap('CDG', 'FR', 49.01, 2.55), destination: ap('LHR', 'GB', 51.47, -0.46) }),
      makeFlight({ id: 'F3', status: 'cancelled' }),
      makeFlight({ id: 'F4', flightDate: '2025-01-01', scheduledDeparture: '2025-01-01T10:00:00.000Z' }),
    ];
    const map = buildYearMap(flights, 2026);
    expect(map.year).toBe(2026);
    expect(map.flightCount).toBe(2);
    expect(map.arcs.map((a) => a.id)).toEqual(['F1', 'F2']);
    const cdg = map.airports.find((a) => a.iata === 'CDG');
    expect(cdg?.flights).toBe(2);
    expect(map.totalKm).toBe(
      Math.round((haversineKm(49.01, 2.55, 40.64, -73.78) + haversineKm(49.01, 2.55, 51.47, -0.46)) * 10) / 10,
    );
    for (const arc of map.arcs) {
      for (const segment of arc.segments) {
        for (const p of segment) {
          expect(p.x).toBeGreaterThanOrEqual(0);
          expect(p.x).toBeLessThanOrEqual(MAP_WIDTH);
          expect(p.y).toBeGreaterThanOrEqual(0);
          expect(p.y).toBeLessThanOrEqual(MAP_HEIGHT);
        }
      }
    }
  });

  it('splits an arc crossing the antimeridian into several segments (AKL→HNL)', () => {
    const akl = ap('AKL', 'NZ', -37.01, 174.79);
    const hnl = ap('HNL', 'US', 21.32, -157.92);
    const map = buildYearMap([makeFlight({ id: 'NZ10', origin: akl, destination: hnl })], 2026);
    expect(map.arcs[0]?.segments.length).toBeGreaterThanOrEqual(2);
  });

  it('returns an empty map for a year without flights', () => {
    expect(buildYearMap([makeFlight({ id: 'F1' })], 2030)).toEqual({
      year: 2030,
      flightCount: 0,
      totalKm: 0,
      arcs: [],
      airports: [],
    });
  });
});

describe('graticuleLines', () => {
  it('draws meridians every 30° and parallels every 30°', () => {
    const lines = graticuleLines();
    expect(lines.length).toBe(13 + 5);
  });
});

describe('year map generation budget', () => {
  it('projects a large synthetic logbook well under 1 s (share image budget)', () => {
    // Budget documenté : la carte de partage est générée côté client en ≤ 1 s. La projection
    // (seule partie à coût variable, le rendu Canvas étant linéaire en le nombre de primitives)
    // est mesurée ici sur 2 000 vols synthétiques, soit ~200× le carnet réel de 12 vols de J2.
    const flights: Flight[] = [];
    for (let i = 0; i < 2000; i++) {
      const lon = -180 + ((i * 137.5) % 360);
      const lat = -80 + ((i * 61.8) % 160);
      flights.push(
        makeFlight({
          id: `F${i}`,
          flightDate: '2026-06-15',
          origin: ap('AAA', 'FR', lat, lon),
          destination: ap('BBB', 'US', -lat, -lon),
        }),
      );
    }
    const start = performance.now();
    const map = buildYearMap(flights, 2026);
    const elapsedMs = performance.now() - start;
    expect(map.arcs.length).toBe(2000);
    expect(elapsedMs).toBeLessThan(1000);
    console.log(`buildYearMap(2000 vols) = ${elapsedMs.toFixed(1)} ms`);
  });
});
