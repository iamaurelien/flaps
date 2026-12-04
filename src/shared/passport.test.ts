import { describe, expect, it } from 'vitest';
import type { AirportRef, Flight } from './flights.ts';
import { haversineKm } from './geo.ts';
import {
  computePassportStats,
  flightArrivalMs,
  flightDepartureMs,
  flightDurationMs,
  flightEndPoint,
  flightRouteKm,
  flightsForYear,
  isFlown,
  isLocatable,
} from './passport.ts';

function ap(iata: string, country: string, lat: number, lon: number): AirportRef {
  return { iata, icao: iata, name: iata, city: iata, country, lat, lon, tz: 'UTC' };
}

/** Repli du repo pour un IATA absent de l'index : pas de pays, coordonnées (0,0). */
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

describe('flightDepartureMs / flightArrivalMs / flightDurationMs / flightRouteKm', () => {
  it('uses scheduled times when no actual time exists', () => {
    expect(flightDurationMs(makeFlight({ id: 'F1' }))).toBe(8 * 3_600_000);
    expect(flightDepartureMs(makeFlight({ id: 'F1' }))).toBe(Date.parse('2026-06-15T10:00:00.000Z'));
    expect(flightArrivalMs(makeFlight({ id: 'F1' }))).toBe(Date.parse('2026-06-15T18:00:00.000Z'));
  });

  it('uses actual times when both exist', () => {
    const f = makeFlight({
      id: 'F2',
      actualDeparture: '2026-06-15T10:25:00.000Z',
      actualArrival: '2026-06-15T18:03:00.000Z',
      delayMinutes: 25,
    });
    expect(flightDurationMs(f)).toBe(7 * 3_600_000 + 38 * 60_000);
  });

  it('estimates the arrival from the delay while the flight is active', () => {
    const f = makeFlight({
      id: 'F3',
      status: 'active',
      actualDeparture: '2026-06-15T10:25:00.000Z',
      delayMinutes: 25,
    });
    // départ réel 10:25, arrivée estimée 18:25 (prévue + retard) → durée inchangée de 8 h
    expect(flightArrivalMs(f)).toBe(Date.parse('2026-06-15T18:25:00.000Z'));
    expect(flightDurationMs(f)).toBe(8 * 3_600_000);
  });

  it('measures the route to the diversion airport when diverted', () => {
    const bos = ap('BOS', 'US', 42.36, -71.01);
    const f = makeFlight({ id: 'F4', status: 'diverted', divertedTo: bos });
    expect(flightEndPoint(f).iata).toBe('BOS');
    expect(flightRouteKm(f)).toBeCloseTo(haversineKm(49.01, 2.55, 42.36, -71.01), 10);
  });
});

describe('isFlown / isLocatable', () => {
  it('counts only landed and diverted as flown', () => {
    expect(isFlown('landed')).toBe(true);
    expect(isFlown('diverted')).toBe(true);
    expect(isFlown('active')).toBe(false);
    expect(isFlown('scheduled')).toBe(false);
    expect(isFlown('cancelled')).toBe(false);
  });

  it('rejects the repo fallback (country vide, coordonnées 0,0)', () => {
    expect(isLocatable(ap('CDG', 'FR', 49.01, 2.55))).toBe(true);
    expect(isLocatable(unknownAp('XXX'))).toBe(false);
    expect(isLocatable(ap('NULL', '', 10, 10))).toBe(false);
  });
});

describe('computePassportStats', () => {
  it('counts only flown and locatable flights in the totals; active/cancelled/unlocalized apart', () => {
    const bos = ap('BOS', 'US', 42.36, -71.01);
    const flights = [
      makeFlight({ id: 'AF1', airline: { iata: 'AF', name: 'Air France' }, flightDate: '2026-06-15' }),
      makeFlight({
        id: 'IB1',
        airline: { iata: 'IB', name: 'Iberia' },
        flightDate: '2025-12-31',
        origin: ap('MAD', 'ES', 40.49, -3.57),
        destination: ap('JFK', 'US', 40.64, -73.78),
        divertedTo: bos,
        status: 'diverted',
      }),
      makeFlight({ id: 'AC1', status: 'active' }),
      makeFlight({ id: 'SC1', status: 'scheduled' }),
      makeFlight({ id: 'XX1', airline: { iata: 'XX', name: null }, status: 'cancelled' }),
      // vol effectué mais aéroport d'arrivée inconnu du index : exclu des totaux, compté à part
      makeFlight({ id: 'UN1', airline: { iata: 'UN', name: null }, destination: unknownAp('ZZZ') }),
    ];
    const stats = computePassportStats(flights);
    expect(stats.flightCount).toBe(2);
    expect(stats.activeCount).toBe(1);
    expect(stats.cancelledCount).toBe(1);
    expect(stats.unlocalizedCount).toBe(1);
    const expectedKm = haversineKm(49.01, 2.55, 40.64, -73.78) + haversineKm(40.49, -3.57, 42.36, -71.01);
    expect(stats.totalKm).toBe(Math.round(expectedKm * 10) / 10);
    expect(stats.flightMs).toBe(16 * 3_600_000);
    // pas de pays fantôme ''
    expect(stats.countries).toEqual(['ES', 'FR', 'US']);
    // la compagnie du vol non localisé n'apparaît pas non plus
    expect(stats.airlines).toEqual([
      { iata: 'AF', name: 'Air France', flights: 1 },
      { iata: 'IB', name: 'Iberia', flights: 1 },
    ]);
    expect(stats.years).toEqual([2026, 2025]);
  });

  it('returns zeros and empty lists for an empty logbook', () => {
    expect(computePassportStats([])).toEqual({
      flightCount: 0,
      activeCount: 0,
      cancelledCount: 0,
      unlocalizedCount: 0,
      totalKm: 0,
      flightMs: 0,
      countries: [],
      airlines: [],
      years: [],
      flownYears: [],
    });
  });
});

describe('flightsForYear', () => {
  it('keeps only the flown flights of the year, sorted by departure', () => {
    const flights = [
      makeFlight({ id: 'B', flightDate: '2026-06-20', scheduledDeparture: '2026-06-20T10:00:00.000Z' }),
      makeFlight({ id: 'A', flightDate: '2026-06-10', scheduledDeparture: '2026-06-10T10:00:00.000Z' }),
      makeFlight({ id: 'C', flightDate: '2026-06-15', status: 'cancelled' }),
      makeFlight({ id: 'D', flightDate: '2025-06-15' }),
      makeFlight({ id: 'E', flightDate: '2026-06-16', status: 'active' }),
      makeFlight({ id: 'F', flightDate: '2026-06-17', status: 'scheduled' }),
    ];
    expect(flightsForYear(flights, 2026).map((f) => f.id)).toEqual(['A', 'B']);
    expect(flightsForYear(flights, 2024)).toEqual([]);
  });
});
