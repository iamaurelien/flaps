import { describe, expect, it } from 'vitest';
import type { AirportRef } from './flights.ts';
import {
  AIRLINE_TONE_COUNT,
  airlineBadgeTone,
  airlineMonogram,
  computeFlightTimeline,
  type Flight,
  flightCardState,
  partitionFlights,
  toDayOffset,
  totalFlights,
} from './flights.ts';

const CDG: AirportRef = {
  iata: 'CDG',
  icao: 'LFPG',
  name: 'Charles de Gaulle',
  city: 'Paris',
  country: 'FR',
  lat: 49,
  lon: 2.5,
  tz: 'Europe/Paris',
};
const JFK: AirportRef = { ...CDG, iata: 'JFK', icao: 'KJFK', tz: 'America/New_York' };
const NOW = Date.UTC(2026, 5, 15, 12);
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();

const flight = (o: Partial<Flight>): Flight => ({
  id: 'x',
  tripId: null,
  flightNumber: 'XX1',
  airline: { iata: 'XX', name: null },
  flightDate: '2026-06-15',
  origin: CDG,
  destination: JFK,
  divertedTo: null,
  scheduledDeparture: at(0),
  scheduledArrival: at(480),
  actualDeparture: null,
  actualArrival: null,
  delayMinutes: 0,
  status: 'scheduled',
  source: 'manual',
  distanceKm: 0,
  arrivalDayOffset: 0,
  live: null,
  ...o,
});

describe('partitionFlights', () => {
  it('splits past and upcoming flights by status, schedule and effective arrival', () => {
    const { upcoming, past } = partitionFlights(
      [
        flight({
          id: 'active',
          status: 'active',
          scheduledDeparture: at(-180),
          actualDeparture: at(-155),
          delayMinutes: 25,
        }),
        flight({ id: 'scheduled', scheduledDeparture: at(120) }),
        flight({ id: 'over-schedule', scheduledDeparture: at(-600), scheduledArrival: at(-100) }),
        flight({
          id: 'delayed-still-airborne',
          scheduledDeparture: at(-600),
          scheduledArrival: at(-100),
          delayMinutes: 300,
        }),
        flight({ id: 'cancelled-future', status: 'cancelled', scheduledDeparture: at(1440) }),
        flight({ id: 'cancelled-past', status: 'cancelled', scheduledDeparture: at(-1440) }),
        flight({ id: 'landed', status: 'landed', scheduledDeparture: at(-150) }),
        flight({ id: 'diverted', status: 'diverted', scheduledDeparture: at(-2880) }),
      ],
      NOW,
    );
    expect(upcoming.map((f) => f.id)).toEqual(['delayed-still-airborne', 'active', 'scheduled', 'cancelled-future']);
    expect(past.map((f) => f.id)).toEqual(['landed', 'over-schedule', 'cancelled-past', 'diverted']);
  });

  it('sorts upcoming ascending and past descending, ties by flight number then id', () => {
    const { upcoming, past } = partitionFlights(
      [
        flight({ id: 'b', flightNumber: 'ZZ1', scheduledDeparture: at(300) }),
        flight({ id: 'c', flightNumber: 'AA1', scheduledDeparture: at(300) }),
        flight({ id: 'a', scheduledDeparture: at(600) }),
        flight({ id: 'z', flightNumber: 'AA1', status: 'landed', scheduledDeparture: at(-300) }),
        flight({ id: 'y', flightNumber: 'AA0', status: 'landed', scheduledDeparture: at(-300) }),
        flight({ id: 'w', status: 'landed', scheduledDeparture: at(-600) }),
      ],
      NOW,
    );
    expect(upcoming.map((f) => f.id)).toEqual(['c', 'b', 'a']);
    expect(past.map((f) => f.id)).toEqual(['y', 'z', 'w']);
  });
});

describe('toDayOffset', () => {
  it('accepts only -1, 0, 1 and 2', () => {
    expect([-1, 0, 1, 2].map(toDayOffset)).toEqual([-1, 0, 1, 2]);
    expect(toDayOffset(3)).toBeNull();
    expect(toDayOffset('1')).toBeNull();
  });
});

describe('totalFlights', () => {
  it('counts past and upcoming flights, not only upcoming ones', () => {
    const past = (id: string) =>
      flight({ id, status: 'landed', scheduledDeparture: at(-600), scheduledArrival: at(-120) });
    const list = partitionFlights(
      [past('p1'), past('p2'), past('p3'), flight({ id: 'u1', scheduledDeparture: at(60) }), flight({ id: 'u2' })],
      NOW,
    );
    expect(list.upcoming).toHaveLength(2);
    expect(totalFlights(list)).toBe(5);
  });

  it('is 0 for an empty logbook and counts a lone past flight', () => {
    expect(totalFlights({ upcoming: [], past: [] })).toBe(0);
    expect(totalFlights({ upcoming: [], past: [flight({ id: 'p', status: 'landed' })] })).toBe(1);
  });
});

describe('airlineMonogram & airlineBadgeTone', () => {
  it('extracts 2-3 character IATA/ICAO codes with safe fallbacks', () => {
    expect(airlineMonogram('AF1234', 'af')).toBe('AF');
    expect(airlineMonogram('AFR1234', 'AFR')).toBe('AFR');
    expect(airlineMonogram('U22345', '')).toBe('U2');
    expect(airlineMonogram('DLH400', null)).toBe('DLH');
    expect(airlineMonogram('BA303')).toBe('BA');
    expect(airlineMonogram('x')).toBe('X');
    expect(airlineMonogram('   ')).toBe('--');
  });

  it('produces deterministic tone indices within bounds', () => {
    const toneA = airlineBadgeTone('AF');
    expect(toneA).toBe(airlineBadgeTone('af'));
    expect(toneA).toBeGreaterThanOrEqual(0);
    expect(toneA).toBeLessThan(AIRLINE_TONE_COUNT);
    const seen = new Set(['AF', 'LH', 'BA', 'UA', 'SQ', 'QF', 'NZ', 'LX', 'IB', 'AA'].map(airlineBadgeTone));
    expect(seen.size).toBeGreaterThan(2);
  });
});

describe('flightCardState', () => {
  it('classifies active, upcoming and past flights including cancelled edge cases', () => {
    expect(flightCardState(flight({ status: 'active' }), 'before', NOW)).toBe('active');
    expect(flightCardState(flight({ status: 'scheduled' }), 'airborne', NOW)).toBe('active');
    expect(flightCardState(flight({ status: 'scheduled' }), 'before', NOW)).toBe('upcoming');
    expect(flightCardState(flight({ status: 'scheduled' }), 'after', NOW)).toBe('past');
    expect(flightCardState(flight({ status: 'landed' }), 'before', NOW)).toBe('past');
    expect(flightCardState(flight({ status: 'diverted' }), 'before', NOW)).toBe('past');
    expect(flightCardState(flight({ status: 'cancelled', scheduledDeparture: at(60) }), 'before', NOW)).toBe(
      'upcoming',
    );
    expect(flightCardState(flight({ status: 'cancelled', scheduledDeparture: at(-60) }), 'before', NOW)).toBe('past');
  });
});

describe('computeFlightTimeline', () => {
  it('marks departure current before takeoff', () => {
    const steps = computeFlightTimeline(flight({ status: 'scheduled' }), { phase: 'before', fraction: 0 });
    expect(steps.map((s) => `${s.stage}:${s.state}`)).toEqual([
      'departure:current',
      'takeoff:upcoming',
      'inflight:upcoming',
      'landing:upcoming',
      'arrival:upcoming',
    ]);
  });

  it('advances across takeoff, inflight and landing while airborne', () => {
    expect(
      computeFlightTimeline(flight({ status: 'active' }), { phase: 'airborne', fraction: 0.04 }).map((s) => s.state),
    ).toEqual(['done', 'current', 'upcoming', 'upcoming', 'upcoming']);
    expect(
      computeFlightTimeline(flight({ status: 'active' }), { phase: 'airborne', fraction: 0.45 }).map((s) => s.state),
    ).toEqual(['done', 'done', 'current', 'upcoming', 'upcoming']);
    expect(
      computeFlightTimeline(flight({ status: 'active' }), { phase: 'airborne', fraction: 0.94 }).map((s) => s.state),
    ).toEqual(['done', 'done', 'done', 'current', 'upcoming']);
  });

  it('marks all steps done when landed or diverted, and departure cancelled when cancelled', () => {
    expect(
      computeFlightTimeline(flight({ status: 'landed' }), { phase: 'after', fraction: 1 }).map((s) => s.state),
    ).toEqual(['done', 'done', 'done', 'done', 'done']);
    expect(
      computeFlightTimeline(flight({ status: 'diverted' }), { phase: 'after', fraction: 1 }).map((s) => s.state),
    ).toEqual(['done', 'done', 'done', 'done', 'done']);
    expect(
      computeFlightTimeline(flight({ status: 'cancelled' }), { phase: 'before', fraction: 0 }).map((s) => s.state),
    ).toEqual(['cancelled', 'upcoming', 'upcoming', 'upcoming', 'upcoming']);
  });
});
