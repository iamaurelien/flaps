import { describe, expect, it } from 'vitest';
import type { AirportRef, Flight } from './flights.ts';
import { haversineKm } from './geo.ts';
import {
  arcsPath,
  buildYearMap,
  graticuleLines,
  graticulePath,
  layoutCoversPoint,
  layoutPoint,
  MAP_HEIGHT,
  MAP_WIDTH,
  placeLabels,
  projectPoint,
  shareImageLayout,
} from './passportMap.ts';

function ap(iata: string, country: string, lat: number, lon: number): AirportRef {
  return { iata, icao: iata, name: iata, city: iata, country, lat, lon, tz: 'UTC' };
}

function unknownAp(iata: string): AirportRef {
  return { iata, icao: '', name: iata, city: '', country: '', lat: 0, lon: 0, tz: 'UTC' };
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
    status: 'landed',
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
  it('builds one arc per flown flight of the year and dedupes airports with counts', () => {
    const flights = [
      makeFlight({ id: 'F1' }),
      makeFlight({ id: 'F2', origin: ap('CDG', 'FR', 49.01, 2.55), destination: ap('LHR', 'GB', 51.47, -0.46) }),
      makeFlight({ id: 'F3', status: 'cancelled' }),
      makeFlight({ id: 'F4', status: 'scheduled', flightDate: '2026-06-18' }),
      makeFlight({ id: 'F5', flightDate: '2025-01-01', scheduledDeparture: '2025-01-01T10:00:00.000Z' }),
    ];
    const map = buildYearMap(flights, 2026);
    expect(map.year).toBe(2026);
    expect(map.flightCount).toBe(2);
    expect(map.arcs.map((a) => a.id)).toEqual(['F1', 'F2']);
    expect(map.airports.find((a) => a.iata === 'CDG')?.flights).toBe(2);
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

  it('skips flights with an unknown airport instead of drawing an arc to (0,0)', () => {
    const map = buildYearMap([makeFlight({ id: 'F1' }), makeFlight({ id: 'F2', destination: unknownAp('ZZZ') })], 2026);
    expect(map.arcs.map((a) => a.id)).toEqual(['F1']);
    expect(map.airports.some((a) => a.iata === 'ZZZ')).toBe(false);
    expect(map.airports.every((a) => a.x !== 180 || a.y !== 90)).toBe(true); // aucun point en (0°,0°)
  });

  it('splits an arc crossing the antimeridian into several segments (AKL→HNL)', () => {
    const akl = ap('AKL', 'NZ', -37.01, 174.79);
    const hnl = ap('HNL', 'US', 21.32, -157.92);
    const map = buildYearMap([makeFlight({ id: 'NZ10', origin: akl, destination: hnl })], 2026);
    expect(map.arcs[0]?.segments.length).toBeGreaterThanOrEqual(2);
  });

  it('returns an empty map for a year without flown flights', () => {
    expect(buildYearMap([makeFlight({ id: 'F1', status: 'scheduled' })], 2026)).toEqual({
      year: 2026,
      flightCount: 0,
      totalKm: 0,
      arcs: [],
      airports: [],
    });
  });
});

describe('graticuleLines', () => {
  it('draws meridians every 30° and parallels every 30°', () => {
    expect(graticuleLines().length).toBe(13 + 5);
  });
});

describe('shareImageLayout (image de partage)', () => {
  it('covers the whole 360×180 map space: no point of the map is clipped, AKL included', () => {
    const layout = shareImageLayout(3);
    // le clip couvre exactement l'espace dessiné
    expect(layout.mapWidth).toBe(MAP_WIDTH * layout.scale);
    expect(layout.mapHeight).toBe(MAP_HEIGHT * layout.scale);
    expect(layout.canvasWidth).toBeGreaterThanOrEqual(layout.mapLeft + layout.mapWidth);
    expect(layout.canvasHeight).toBeGreaterThanOrEqual(layout.mapTop + layout.mapHeight);
    // les 4 coins de la carte sont visibles
    for (const corner of [
      { x: 0, y: 0 },
      { x: MAP_WIDTH, y: 0 },
      { x: 0, y: MAP_HEIGHT },
      { x: MAP_WIDTH, y: MAP_HEIGHT },
    ]) {
      expect(layoutCoversPoint(layout, corner)).toBe(true);
    }
    // AKL (174,79°E, 37,01°S → x=354,79) est dans la zone visible : NZ10 AKL→HNL n'est pas tronqué
    const akl = projectPoint(174.7863, -37.012);
    expect(akl.x).toBeGreaterThan(344); // là où l'ancien clip s'arrêtait
    expect(layoutCoversPoint(layout, akl)).toBe(true);
    const px = layoutPoint(layout, akl);
    expect(px.x).toBeLessThanOrEqual(layout.mapLeft + layout.mapWidth);
    expect(px.y).toBeLessThanOrEqual(layout.mapTop + layout.mapHeight);
  });

  it('covers every point of a synthetic world map (coins et extrême est)', () => {
    const layout = shareImageLayout(3);
    const flights = [
      makeFlight({
        id: 'AKL-HNL',
        origin: ap('AKL', 'NZ', -37.01, 174.79),
        destination: ap('HNL', 'US', 21.32, -157.92),
      }),
      makeFlight({
        id: 'EWR-LAX',
        origin: ap('EWR', 'US', 40.69, -74.17),
        destination: ap('LAX', 'US', 33.94, -118.41),
      }),
    ];
    const map = buildYearMap(flights, 2026);
    for (const arc of map.arcs) {
      for (const segment of arc.segments) {
        for (const p of segment) expect(layoutCoversPoint(layout, p)).toBe(true);
      }
    }
    for (const airport of map.airports) expect(layoutCoversPoint(layout, airport)).toBe(true);
  });
});

describe('year map generation budget', () => {
  it('projects a large synthetic logbook well under 1 s (share image budget)', () => {
    // Budget documenté : la carte de partage est générée côté client en ≤ 1 s. La projection
    // (seule partie à coût variable, le rendu Canvas étant linéaire en le nombre de primitives)
    // est mesurée ici sur 2 000 vols synthétiques.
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

describe('chemins SVG fusionnés', () => {
  it('graticulePath : un seul chemin pour toutes les lignes du graticule', () => {
    const d = graticulePath();
    expect(d.split('M').length - 1).toBe(graticuleLines().length);
    expect(d.startsWith('M0 0L0 180')).toBe(true);
  });

  it('arcsPath : un sous-chemin par segment de géodésique, vide sans vol', () => {
    const flights = [
      makeFlight({ id: 'F1' }),
      makeFlight({
        id: 'F2',
        origin: ap('AKL', 'NZ', -37.01, 174.79),
        destination: ap('HNL', 'US', 21.32, -157.92),
      }),
    ];
    const map = buildYearMap(flights, 2026);
    const segments = map.arcs.reduce((n, a) => n + a.segments.length, 0);
    expect(segments).toBeGreaterThan(2); // AKL→HNL coupe l'antiméridien
    expect(arcsPath(map).split('M').length - 1).toBe(segments);
    expect(arcsPath(buildYearMap([], 2026))).toBe('');
  });
});

describe('placeLabels', () => {
  const at = (iata: string, x: number, y: number, flights = 1) => ({ iata, x, y, flights });
  const opts = { fontSize: 6.5, maxLabels: 30, dotRadius: 1.8 };

  it('pose chaque étiquette à droite quand la place est libre', () => {
    const labels = placeLabels([at('CDG', 100, 50), at('JFK', 200, 60)], opts);
    expect(labels).toEqual([
      expect.objectContaining({ iata: 'CDG', anchor: 'start' }),
      expect.objectContaining({ iata: 'JFK', anchor: 'start' }),
    ]);
  });

  it('bascule à gauche près du bord droit au lieu de déborder', () => {
    const [label] = placeLabels([at('AKL', 357, 80)], opts);
    expect(label?.anchor).not.toBe('start');
    expect(label?.x).toBeLessThanOrEqual(MAP_WIDTH);
  });

  it('omet l’étiquette qui chevauche une autre plutôt que de superposer du texte', () => {
    const labels = placeLabels([at('CDG', 100, 50, 3), at('LHR', 100.5, 50.5, 1)], opts);
    const boxes = labels.map((l) => l.iata);
    expect(boxes).toContain('CDG'); // le plus fréquenté est servi en premier
    for (const l of labels) {
      expect(l.x).toBeGreaterThanOrEqual(0);
      expect(l.x).toBeLessThanOrEqual(MAP_WIDTH);
    }
  });

  it('ne place aucune étiquette au-delà de maxLabels aéroports, ni sans aéroport', () => {
    const many = Array.from({ length: 31 }, (_, i) => at(`A${i}`, 10 + i * 10, 50));
    expect(placeLabels(many, opts)).toEqual([]);
    expect(placeLabels([], opts)).toEqual([]);
  });
});
