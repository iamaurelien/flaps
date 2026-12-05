import { describe, expect, it } from 'vitest';
import {
  computeFlightRecords,
  EARTH_CIRCUMFERENCE_KM,
  earthLapsFromKm,
  filterFlightListByYear,
  listFlightYears,
} from './flightRecords.ts';
import type { AirportRef, Flight, FlightList } from './flights.ts';

function ap(iata: string, city: string, country: string, lat: number, lon: number): AirportRef {
  return { iata, icao: iata, name: iata, city, country, lat, lon, tz: 'UTC' };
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
    origin: ap('CDG', 'Paris', 'FR', 49.01, 2.55),
    destination: ap('JFK', 'New York', 'US', 40.64, -73.78),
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

describe('earthLapsFromKm', () => {
  it('returns 0 for non-positive or non-finite values and exact ratio otherwise', () => {
    expect(earthLapsFromKm(0)).toBe(0);
    expect(earthLapsFromKm(-100)).toBe(0);
    expect(earthLapsFromKm(Number.NaN)).toBe(0);
    expect(earthLapsFromKm(EARTH_CIRCUMFERENCE_KM)).toBeCloseTo(1, 6);
    expect(earthLapsFromKm(EARTH_CIRCUMFERENCE_KM * 2.5)).toBeCloseTo(2.5, 6);
  });
});

describe('computeFlightRecords', () => {
  it('returns empty records when no flown locatable flights exist', () => {
    const res = computeFlightRecords([
      makeFlight({ id: 'S1', status: 'scheduled' }),
      makeFlight({ id: 'A1', status: 'active' }),
      makeFlight({ id: 'C1', status: 'cancelled' }),
      makeFlight({ id: 'U1', status: 'landed', destination: unknownAp('ZZZ') }),
    ]);
    expect(res).toEqual({
      flightCount: 0,
      earthLaps: 0,
      airportCount: 0,
      longestFlight: null,
      shortestFlight: null,
      topAirport: null,
      topAirline: null,
    });
  });

  it('computes longest, shortest, top airport, top airline, and earth laps deterministically', () => {
    const cdg = ap('CDG', 'Paris', 'FR', 49.01, 2.55);
    const lhr = ap('LHR', 'London', 'GB', 51.47, -0.45);
    const per = ap('PER', 'Perth', 'AU', -31.94, 115.97);
    const bos = ap('BOS', 'Boston', 'US', 42.36, -71.01);

    const flights: Flight[] = [
      makeFlight({
        id: 'QF9',
        flightNumber: 'QF9',
        airline: { iata: 'QF', name: 'Qantas' },
        origin: per,
        destination: lhr,
        scheduledDeparture: '2026-06-10T10:00:00.000Z',
        scheduledArrival: '2026-06-11T03:30:00.000Z',
      }),
      makeFlight({
        id: 'BA303',
        flightNumber: 'BA303',
        flightDate: '2026-06-12',
        airline: { iata: 'BA', name: 'British Airways' },
        origin: cdg,
        destination: lhr,
        scheduledDeparture: '2026-06-12T08:00:00.000Z',
        scheduledArrival: '2026-06-12T09:15:00.000Z',
      }),
      makeFlight({
        id: 'BA304',
        flightNumber: 'BA304',
        flightDate: '2026-06-14',
        airline: { iata: 'BA', name: null },
        origin: lhr,
        destination: cdg,
        scheduledDeparture: '2026-06-14T10:00:00.000Z',
        scheduledArrival: '2026-06-14T11:15:00.000Z',
      }),
      // Diverted flight counts the diversion airport (BOS), not JFK.
      makeFlight({
        id: 'AF1',
        flightNumber: 'AF1',
        airline: { iata: 'AF', name: 'Air France' },
        origin: cdg,
        destination: ap('JFK', 'New York', 'US', 40.64, -73.78),
        divertedTo: bos,
        status: 'diverted',
      }),
    ];

    const res = computeFlightRecords(flights);
    expect(res.flightCount).toBe(4);
    expect(res.airportCount).toBe(4);
    expect(res.earthLaps).toBeGreaterThan(0.5);
    expect(res.longestFlight?.flightNumber).toBe('QF9');
    expect(res.longestFlight?.originIata).toBe('PER');
    expect(res.longestFlight?.destinationIata).toBe('LHR');
    expect(res.shortestFlight?.flightNumber).toBe('BA304'); // tie with BA303, more recent date wins
    expect(res.topAirport).toEqual({ iata: 'CDG', city: 'Paris', country: 'FR', visits: 3 }); // CDG & LHR tied at 3 -> CDG < LHR
    expect(res.topAirline).toEqual({ iata: 'BA', name: 'British Airways', flights: 2 });
  });

  it('fills missing airline name from later flights and tie-breaks equal flights by date then id', () => {
    const f1 = makeFlight({
      id: 'B-flight',
      flightNumber: 'AF10',
      airline: { iata: 'AF', name: null },
      flightDate: '2026-05-01',
    });
    const f2 = makeFlight({
      id: 'A-flight',
      flightNumber: 'AF11',
      airline: { iata: 'AF', name: 'Air France' },
      flightDate: '2026-05-01',
    });
    const f3 = makeFlight({
      id: 'C-flight',
      flightNumber: 'BA10',
      airline: { iata: 'BA', name: 'British Airways' },
      flightDate: '2026-06-01',
    });
    const f4 = makeFlight({
      id: 'D-flight',
      flightNumber: 'BA11',
      airline: { iata: 'BA', name: 'British Airways' },
      flightDate: '2026-06-01',
    });

    const tieSameDate = computeFlightRecords([f1, f2]);
    expect(tieSameDate.longestFlight?.id).toBe('A-flight');
    expect(tieSameDate.shortestFlight?.id).toBe('A-flight');
    expect(tieSameDate.topAirline).toEqual({ iata: 'AF', name: 'Air France', flights: 2 });

    const tieAirlines = computeFlightRecords([f1, f2, f3, f4]);
    expect(tieAirlines.topAirline?.iata).toBe('AF'); // tied at 2 -> AF < BA
    expect(tieAirlines.longestFlight?.id).toBe('C-flight'); // 2026-06-01 beats 2026-05-01, C < D
  });
});

describe('listFlightYears / filterFlightListByYear', () => {
  const list: FlightList = {
    upcoming: [
      makeFlight({ id: 'U1', flightDate: '2026-06-15', status: 'scheduled' }),
      makeFlight({ id: 'U2', flightDate: '2027-01-10', status: 'scheduled' }),
    ],
    past: [
      makeFlight({ id: 'P1', flightDate: '2025-11-02', status: 'landed' }),
      makeFlight({ id: 'P2', flightDate: '2026-02-20', status: 'landed' }),
    ],
  };

  it('lists distinct years sorted descending and handles null', () => {
    expect(listFlightYears(null)).toEqual([]);
    expect(listFlightYears(list)).toEqual([2027, 2026, 2025]);
  });

  it('filters both upcoming and past by year, or returns original list for null', () => {
    expect(filterFlightListByYear(list, null)).toBe(list);
    const filtered = filterFlightListByYear(list, 2026);
    expect(filtered.upcoming.map((f) => f.id)).toEqual(['U1']);
    expect(filtered.past.map((f) => f.id)).toEqual(['P2']);
  });
});
