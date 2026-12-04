import { describe, expect, it } from 'vitest';
import {
  computeFlightProgress,
  formatProgressPercent,
  type ProgressFlight,
  withLivePosition,
} from './flightProgress.ts';
import { haversineKm } from './geo.ts';

const CDG = { lat: 49.009, lon: 2.5541 };
const JFK = { lat: 40.6394, lon: -73.7793 };
const BOS = { lat: 42.3643, lon: -71.0052 };
const AKL = { lat: -37.0082, lon: 174.7917 };
const HNL = { lat: 21.3187, lon: -157.9225 };

const MIN = 60_000;
const DEP = Date.parse('2026-06-15T09:00:00.000Z');
const ARR = Date.parse('2026-06-15T17:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

function flight(overrides: Partial<ProgressFlight> = {}): ProgressFlight {
  return {
    scheduledDeparture: iso(DEP),
    scheduledArrival: iso(ARR),
    actualDeparture: null,
    actualArrival: null,
    delayMinutes: 0,
    status: 'scheduled',
    origin: CDG,
    destination: JFK,
    divertedTo: null,
    ...overrides,
  };
}

/** Angular distance between two compass headings, in degrees. */
const headingGap = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

describe('computeFlightProgress', () => {
  it('is before departure: fraction 0, parked at the origin', () => {
    const p = computeFlightProgress(flight(), DEP - 30 * MIN);
    expect(p.phase).toBe('before');
    expect(p.fraction).toBe(0);
    expect(p.position[0]).toBeCloseTo(CDG.lon, 6);
    expect(p.position[1]).toBeCloseTo(CDG.lat, 6);
    expect(p.flownKm).toBe(0);
    expect(p.remainingKm).toBe(p.totalKm);
  });

  it('starts exactly at departure', () => {
    const p = computeFlightProgress(flight({ status: 'active' }), DEP);
    expect(p.phase).toBe('airborne');
    expect(p.fraction).toBe(0);
  });

  it('heads 259.13° at the half-way point of CDG→JFK (independent reference value)', () => {
    const p = computeFlightProgress(flight({ status: 'active' }), (DEP + ARR) / 2);
    expect(p.phase).toBe('airborne');
    expect(p.fraction).toBe(0.5);
    expect(p.headingDeg).toBeCloseTo(259.13, 1);
    // Great-circle midpoint (reference: 51.6086°N, 38.8839°W).
    expect(p.position[1]).toBeCloseTo(51.6086, 2);
    expect(p.position[0]).toBeCloseTo(-38.8839, 2);
    expect(p.flownKm).toBeCloseTo(p.remainingKm, 6);
  });

  it('applies the delay when no actual times are known', () => {
    const p = computeFlightProgress(flight({ delayMinutes: 60 }), DEP + 30 * MIN);
    expect(p.phase).toBe('before');
    expect(p.departureMs).toBe(DEP + 60 * MIN);
    expect(p.arrivalMs).toBe(ARR + 60 * MIN);
  });

  it('prefers actual times over scheduled + delay (AF1234 at NOW: 155 of 480 minutes)', () => {
    const f = flight({ status: 'active', delayMinutes: 25, actualDeparture: iso(DEP + 25 * MIN) });
    const now = Date.parse('2026-06-15T12:00:00.000Z');
    const p = computeFlightProgress(f, now);
    expect(p.phase).toBe('airborne');
    expect(p.fraction).toBeCloseTo(155 / 480, 12);
    expect(formatProgressPercent(p.fraction)).toBe('32\u202F%');
    expect(p.flownKm + p.remainingKm).toBeCloseTo(p.totalKm, 9);
    expect(p.totalKm).toBeCloseTo(haversineKm(CDG.lat, CDG.lon, JFK.lat, JFK.lon), 9);
  });

  it('uses the actual arrival when it differs from schedule + delay', () => {
    const f = flight({
      status: 'landed',
      actualDeparture: iso(DEP + 10 * MIN),
      actualArrival: iso(ARR - 20 * MIN),
      delayMinutes: 10,
    });
    expect(computeFlightProgress(f, ARR - 21 * MIN).phase).toBe('airborne');
    expect(computeFlightProgress(f, ARR - 20 * MIN).phase).toBe('after');
  });

  it('is after arrival: fraction 1, parked at the destination, nothing left to fly', () => {
    const p = computeFlightProgress(flight({ status: 'landed' }), ARR + 5 * 60 * MIN);
    expect(p.phase).toBe('after');
    expect(p.fraction).toBe(1);
    expect(p.position[0]).toBeCloseTo(JFK.lon, 6);
    expect(p.position[1]).toBeCloseTo(JFK.lat, 6);
    expect(p.remainingKm).toBe(0);
    expect(p.headingDeg).toBeGreaterThanOrEqual(0);
    expect(p.headingDeg).toBeLessThan(360);
  });

  it('measures a diverted flight towards its diversion airport', () => {
    const p = computeFlightProgress(flight({ status: 'diverted', divertedTo: BOS }), ARR + MIN);
    expect(p.fraction).toBe(1);
    expect(p.position[0]).toBeCloseTo(BOS.lon, 6);
    expect(p.position[1]).toBeCloseTo(BOS.lat, 6);
    expect(p.totalKm).toBeCloseTo(haversineKm(CDG.lat, CDG.lon, BOS.lat, BOS.lon), 9);
  });

  it('never moves a cancelled flight', () => {
    const p = computeFlightProgress(flight({ status: 'cancelled' }), (DEP + ARR) / 2);
    expect(p.phase).toBe('before');
    expect(p.fraction).toBe(0);
    expect(p.flownKm).toBe(0);
  });

  it('handles a zero or negative duration without dividing by zero', () => {
    const f = flight({ scheduledArrival: iso(DEP) });
    expect(computeFlightProgress(f, DEP - MIN).fraction).toBe(0);
    expect(computeFlightProgress(f, DEP + MIN).fraction).toBe(1);
  });

  it.each([
    ['empty departure', { scheduledDeparture: '' }],
    ['empty arrival', { scheduledArrival: '' }],
    ['unparseable times', { scheduledDeparture: 'n/a', scheduledArrival: 'soon', status: 'active' as const }],
    ['invalid actual and scheduled', { actualDeparture: 'x', scheduledDeparture: 'y' }],
  ])('stays on the ground with %s (never "airborne", never NaN)', (_label, overrides) => {
    const p = computeFlightProgress(flight(overrides), (DEP + ARR) / 2);
    expect(p.phase).toBe('before');
    expect(p.fraction).toBe(0);
    expect(p.flownKm).toBe(0);
    expect(p.position[0]).toBeCloseTo(CDG.lon, 6);
    expect(p.position[1]).toBeCloseTo(CDG.lat, 6);
    expect(Number.isFinite(p.headingDeg)).toBe(true);
    expect(p.remainingKm).toBe(p.totalKm);
  });

  it('handles a zero-length route (origin = destination)', () => {
    const p = computeFlightProgress(flight({ destination: CDG }), (DEP + ARR) / 2);
    expect(p.totalKm).toBe(0);
    expect(p.headingDeg).toBe(0);
    expect(p.position[1]).toBeCloseTo(CDG.lat, 9);
  });

  it('crosses the antimeridian without a longitude jump (AKL→HNL)', () => {
    const f = flight({ origin: AKL, destination: HNL, status: 'active' });
    let prev = computeFlightProgress(f, DEP).position[0];
    for (let i = 1; i <= 100; i++) {
      const lon = computeFlightProgress(f, DEP + ((ARR - DEP) * i) / 100).position[0];
      const jump = Math.abs(lon - prev);
      expect(Math.min(jump, Math.abs(jump - 360))).toBeLessThan(5);
      prev = lon;
    }
    const mid = computeFlightProgress(f, (DEP + ARR) / 2);
    expect(mid.headingDeg).toBeGreaterThan(0);
    expect(mid.headingDeg).toBeLessThan(90);
  });

  it('keeps the heading continuous along the route and consistent across the 50 % switch', () => {
    const f = flight({ status: 'active' });
    const headings = [0.499999, 0.5, 0.500001].map((k) => computeFlightProgress(f, DEP + (ARR - DEP) * k).headingDeg);
    for (let i = 1; i < headings.length; i++) {
      expect(headingGap(headings[i - 1] ?? 0, headings[i] ?? 0)).toBeLessThan(0.001);
    }
    // Westbound from the start, turning towards the south-west.
    expect(headingGap(computeFlightProgress(f, DEP + 1).headingDeg, 292)).toBeLessThan(3);
    expect(headingGap(computeFlightProgress(f, ARR - 1).headingDeg, 233)).toBeLessThan(5);
  });
});

describe('formatProgressPercent', () => {
  it('rounds to whole percent with a narrow no-break space', () => {
    expect(formatProgressPercent(0)).toBe('0\u202F%');
    expect(formatProgressPercent(0.5)).toBe('50\u202F%');
    expect(formatProgressPercent(0.3229)).toBe('32\u202F%');
    expect(formatProgressPercent(1)).toBe('100\u202F%');
  });
});

describe('withLivePosition', () => {
  const NOW = Date.UTC(2026, 5, 15, 15);
  const base = {
    scheduledDeparture: '2026-06-15T12:00:00.000Z',
    scheduledArrival: '2026-06-15T20:00:00.000Z',
    actualDeparture: '2026-06-15T12:25:00.000Z',
    actualArrival: null,
    delayMinutes: 25,
    status: 'active' as const,
    origin: { lat: 49.0097, lon: 2.5479 },
    destination: { lat: 40.6398, lon: -73.7789 },
    divertedTo: null,
  };
  const live = (minutesAgo: number) => ({
    lat: 52.1,
    lon: -30.4,
    altitudeFt: 36000,
    groundSpeedKt: 480,
    headingDeg: 281.7,
    observedAt: new Date(NOW - minutesAgo * 60_000).toISOString(),
    source: 'adsblol' as const,
  });

  it('uses the fresh live position, and derives progress from it', () => {
    const flight = { ...base, live: live(3) };
    const estimate = computeFlightProgress(flight, NOW);
    const shown = withLivePosition(flight, estimate, NOW);
    expect(shown.live).toEqual(flight.live);
    expect(shown.position).toEqual([-30.4, 52.1]);
    expect(shown.headingDeg).toBe(281.7);
    expect(shown.phase).toBe('airborne');
    expect(shown.fraction).toBeGreaterThan(0.3);
    expect(shown.fraction).toBeLessThan(0.7);
    expect(shown.flownKm + shown.remainingKm).toBeGreaterThan(shown.totalKm * 0.99);
  });

  it('shows a live position even when the schedule says the flight is over', () => {
    const late = { ...base, live: live(1), scheduledArrival: '2026-06-15T14:00:00.000Z' };
    const estimate = computeFlightProgress(late, NOW);
    expect(estimate.phase).toBe('after');
    expect(withLivePosition(late, estimate, NOW).phase).toBe('airborne');
  });

  it('falls back to the untouched estimate when stale, missing, or the flight is not active', () => {
    for (const flight of [
      { ...base, live: live(11) },
      { ...base, live: null },
      base,
      { ...base, live: live(1), status: 'landed' as const },
    ]) {
      const estimate = computeFlightProgress(flight, NOW);
      expect(withLivePosition(flight, estimate, NOW)).toEqual({ ...estimate, live: null });
    }
  });

  it('handles a live point at the origin without dividing by zero', () => {
    const flight = { ...base, live: { ...live(1), lat: base.origin.lat, lon: base.origin.lon } };
    expect(withLivePosition(flight, computeFlightProgress(flight, NOW), NOW).fraction).toBeCloseTo(0, 5);
  });
});
