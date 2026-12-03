import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { computeFlightProgress, formatProgressPercent, type ProgressFlight } from './flightProgress.ts';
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
    assert.equal(p.phase, 'before');
    assert.equal(p.fraction, 0);
    assert.ok(Math.abs(p.position[0] - CDG.lon) < 1e-6 && Math.abs(p.position[1] - CDG.lat) < 1e-6);
    assert.equal(p.flownKm, 0);
    assert.equal(p.remainingKm, p.totalKm);
  });

  it('starts exactly at departure', () => {
    const p = computeFlightProgress(flight({ status: 'active' }), DEP);
    assert.equal(p.phase, 'airborne');
    assert.equal(p.fraction, 0);
  });

  it('heads 259.13° at the half-way point of CDG→JFK (independent reference value)', () => {
    const p = computeFlightProgress(flight({ status: 'active' }), (DEP + ARR) / 2);
    assert.equal(p.phase, 'airborne');
    assert.equal(p.fraction, 0.5);
    assert.ok(Math.abs(p.headingDeg - 259.13) < 0.05, `heading ${p.headingDeg}`);
    // Great-circle midpoint (reference: 51.6086°N, 38.8839°W).
    assert.ok(Math.abs(p.position[1] - 51.6086) < 0.01, `lat ${p.position[1]}`);
    assert.ok(Math.abs(p.position[0] + 38.8839) < 0.01, `lon ${p.position[0]}`);
    assert.ok(Math.abs(p.flownKm - p.remainingKm) < 1e-6);
  });

  it('applies the delay when no actual times are known', () => {
    const p = computeFlightProgress(flight({ delayMinutes: 60 }), DEP + 30 * MIN);
    assert.equal(p.phase, 'before');
    assert.equal(p.departureMs, DEP + 60 * MIN);
    assert.equal(p.arrivalMs, ARR + 60 * MIN);
  });

  it('prefers actual times over scheduled + delay (AF1234 at NOW: 155 of 480 minutes)', () => {
    const f = flight({ status: 'active', delayMinutes: 25, actualDeparture: iso(DEP + 25 * MIN) });
    const now = Date.parse('2026-06-15T12:00:00.000Z');
    const p = computeFlightProgress(f, now);
    assert.equal(p.phase, 'airborne');
    assert.ok(Math.abs(p.fraction - 155 / 480) < 1e-12);
    assert.equal(formatProgressPercent(p.fraction), '32\u202F%');
    assert.ok(Math.abs(p.flownKm + p.remainingKm - p.totalKm) < 1e-9);
    assert.ok(Math.abs(p.totalKm - haversineKm(CDG.lat, CDG.lon, JFK.lat, JFK.lon)) < 1e-9);
  });

  it('uses the actual arrival when it differs from schedule + delay', () => {
    const f = flight({
      status: 'landed',
      actualDeparture: iso(DEP + 10 * MIN),
      actualArrival: iso(ARR - 20 * MIN),
      delayMinutes: 10,
    });
    assert.equal(computeFlightProgress(f, ARR - 21 * MIN).phase, 'airborne');
    assert.equal(computeFlightProgress(f, ARR - 20 * MIN).phase, 'after');
  });

  it('is after arrival: fraction 1, parked at the destination, nothing left to fly', () => {
    const p = computeFlightProgress(flight({ status: 'landed' }), ARR + 5 * 60 * MIN);
    assert.equal(p.phase, 'after');
    assert.equal(p.fraction, 1);
    assert.ok(Math.abs(p.position[0] - JFK.lon) < 1e-6 && Math.abs(p.position[1] - JFK.lat) < 1e-6);
    assert.equal(p.remainingKm, 0);
    assert.ok(p.headingDeg >= 0 && p.headingDeg < 360);
  });

  it('measures a diverted flight towards its diversion airport', () => {
    const p = computeFlightProgress(flight({ status: 'diverted', divertedTo: BOS }), ARR + MIN);
    assert.equal(p.fraction, 1);
    assert.ok(Math.abs(p.position[0] - BOS.lon) < 1e-6 && Math.abs(p.position[1] - BOS.lat) < 1e-6);
    assert.ok(Math.abs(p.totalKm - haversineKm(CDG.lat, CDG.lon, BOS.lat, BOS.lon)) < 1e-9);
  });

  it('never moves a cancelled flight', () => {
    const p = computeFlightProgress(flight({ status: 'cancelled' }), (DEP + ARR) / 2);
    assert.equal(p.phase, 'before');
    assert.equal(p.fraction, 0);
    assert.equal(p.flownKm, 0);
  });

  it('handles a zero or negative duration without dividing by zero', () => {
    const f = flight({ scheduledArrival: iso(DEP) });
    assert.equal(computeFlightProgress(f, DEP - MIN).fraction, 0);
    assert.equal(computeFlightProgress(f, DEP + MIN).fraction, 1);
  });

  it('handles a zero-length route (origin = destination)', () => {
    const p = computeFlightProgress(flight({ destination: CDG }), (DEP + ARR) / 2);
    assert.equal(p.totalKm, 0);
    assert.equal(p.headingDeg, 0);
    assert.ok(Math.abs(p.position[1] - CDG.lat) < 1e-9);
  });

  it('crosses the antimeridian without a longitude jump (AKL→HNL)', () => {
    const f = flight({ origin: AKL, destination: HNL, status: 'active' });
    let prev = computeFlightProgress(f, DEP).position[0];
    for (let i = 1; i <= 100; i++) {
      const lon = computeFlightProgress(f, DEP + ((ARR - DEP) * i) / 100).position[0];
      const jump = Math.abs(lon - prev);
      assert.ok(jump < 5 || Math.abs(jump - 360) < 5, `lon jump ${prev} → ${lon}`);
      prev = lon;
    }
    const mid = computeFlightProgress(f, (DEP + ARR) / 2);
    assert.ok(mid.headingDeg > 0 && mid.headingDeg < 90, `NE-bound heading ${mid.headingDeg}`);
  });

  it('keeps the heading continuous along the route and consistent across the 50 % switch', () => {
    const f = flight({ status: 'active' });
    const headings = [0.499999, 0.5, 0.500001].map((k) => computeFlightProgress(f, DEP + (ARR - DEP) * k).headingDeg);
    for (let i = 1; i < headings.length; i++) {
      assert.ok(headingGap(headings[i - 1] ?? 0, headings[i] ?? 0) < 0.001, `heading step ${headings}`);
    }
    // Westbound from the start, turning towards the south-west.
    assert.ok(headingGap(computeFlightProgress(f, DEP + 1).headingDeg, 292) < 3);
    assert.ok(headingGap(computeFlightProgress(f, ARR - 1).headingDeg, 233) < 5);
  });
});

describe('formatProgressPercent', () => {
  it('rounds to whole percent with a narrow no-break space', () => {
    assert.equal(formatProgressPercent(0), '0\u202F%');
    assert.equal(formatProgressPercent(0.5), '50\u202F%');
    assert.equal(formatProgressPercent(0.3229), '32\u202F%');
    assert.equal(formatProgressPercent(1), '100\u202F%');
  });
});
