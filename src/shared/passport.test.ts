import { describe, expect, it } from 'vitest';
import type { AirportRef, Flight } from './flights.ts';
import { haversineKm } from './geo.ts';
import { computePassportStats, flightDurationMs, flightEndPoint, flightRouteKm, flightsForYear } from './passport.ts';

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

describe('flightDurationMs / flightRouteKm / flightEndPoint', () => {
  it('uses scheduled times when no actual time exists', () => {
    expect(flightDurationMs(makeFlight({ id: 'F1' }))).toBe(8 * 3_600_000);
  });

  it('uses actual times when both exist', () => {
    const f = makeFlight({
      id: 'F2',
      status: 'landed',
      actualDeparture: '2026-06-15T10:25:00.000Z',
      actualArrival: '2026-06-15T18:03:00.000Z',
      delayMinutes: 25,
    });
    expect(flightDurationMs(f)).toBe((7 * 3_600_000 + 38 * 60_000) as number);
  });

  it('estimates the arrival from the delay while the flight is active', () => {
    const f = makeFlight({
      id: 'F3',
      status: 'active',
      actualDeparture: '2026-06-15T10:25:00.000Z',
      delayMinutes: 25,
    });
    // départ réel 10:25, arrivée estimée 18:25 (prévue + retard) → durée inchangée de 8 h
    expect(flightDurationMs(f)).toBe(8 * 3_600_000);
  });

  it('measures the route to the diversion airport when diverted', () => {
    const bos = ap('BOS', 'US', 42.36, -71.01);
    const f = makeFlight({ id: 'F4', status: 'diverted', divertedTo: bos });
    expect(flightEndPoint(f).iata).toBe('BOS');
    expect(flightRouteKm(f)).toBeCloseTo(haversineKm(49.01, 2.55, 42.36, -71.01), 10);
  });
});

describe('computePassportStats', () => {
  it('aggregates km, time, countries, airlines and years; cancelled flights only counted apart', () => {
    const bos = ap('BOS', 'US', 42.36, -71.01);
    const mad = ap('MAD', 'ES', 40.49, -3.57);
    const flights = [
      makeFlight({ id: 'AF1', airline: { iata: 'AF', name: 'Air France' }, flightDate: '2026-06-15' }),
      makeFlight({
        id: 'AF2',
        airline: { iata: 'AF', name: null },
        flightDate: '2025-12-31',
        origin: mad,
        destination: ap('JFK', 'US', 40.64, -73.78),
        divertedTo: bos,
        status: 'diverted',
      }),
      makeFlight({ id: 'XX1', airline: { iata: 'XX', name: null }, status: 'cancelled' }),
    ];
    const stats = computePassportStats(flights);
    expect(stats.flightCount).toBe(2);
    expect(stats.cancelledCount).toBe(1);
    const expectedKm = haversineKm(49.01, 2.55, 40.64, -73.78) + haversineKm(40.49, -3.57, 42.36, -71.01);
    expect(stats.totalKm).toBe(Math.round(expectedKm * 10) / 10);
    expect(stats.flightMs).toBe(16 * 3_600_000);
    expect(stats.countries).toEqual(['ES', 'FR', 'US']);
    // la compagnie du vol annulé n'apparaît pas : un vol annulé n'a ni km ni compagnie
    expect(stats.airlines).toEqual([{ iata: 'AF', name: 'Air France', flights: 2 }]);
    expect(stats.years).toEqual([2026, 2025]);
  });

  it('returns zeros and empty lists for an empty logbook', () => {
    expect(computePassportStats([])).toEqual({
      flightCount: 0,
      cancelledCount: 0,
      totalKm: 0,
      flightMs: 0,
      countries: [],
      airlines: [],
      years: [],
    });
  });
});

describe('flightsForYear', () => {
  it('keeps only the non-cancelled flights of the year, sorted by departure', () => {
    const flights = [
      makeFlight({ id: 'B', flightDate: '2026-06-20', scheduledDeparture: '2026-06-20T10:00:00.000Z' }),
      makeFlight({ id: 'A', flightDate: '2026-06-10', scheduledDeparture: '2026-06-10T10:00:00.000Z' }),
      makeFlight({ id: 'C', flightDate: '2026-06-15', status: 'cancelled' }),
      makeFlight({ id: 'D', flightDate: '2025-06-15' }),
    ];
    expect(flightsForYear(flights, 2026).map((f) => f.id)).toEqual(['A', 'B']);
    expect(flightsForYear(flights, 2024)).toEqual([]);
  });
});
