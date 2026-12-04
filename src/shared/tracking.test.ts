import { describe, expect, it } from 'vitest';
import { haversineKm } from './geo.ts';
import {
  AIRBORNE_INTERVAL_MS,
  BACKOFF_MAX_MS,
  estimateDelayMinutes,
  GROUND_INTERVAL_MS,
  isLiveFresh,
  isPlausiblePosition,
  LIVE_FRESH_MS,
  MIN_AIRBORNE_INTERVAL_MS,
  needsLiveRefresh,
  nextPollDelayMs,
  nextUtcMidnight,
  trackingWindow,
  WINDOW_AFTER_MS,
  WINDOW_BEFORE_MS,
} from './tracking.ts';

const HOUR = 3_600_000;
const CDG = { lat: 49.0097, lon: 2.5479 };
const JFK = { lat: 40.6398, lon: -73.7789 };

describe('trackingWindow', () => {
  const base = { schedDep: 10 * HOUR, schedArr: 18 * HOUR, delayMin: 0 };

  it('opens before the scheduled departure and closes after the (delayed) arrival', () => {
    expect(trackingWindow({ ...base, status: 'scheduled' })).toEqual({
      start: 10 * HOUR - WINDOW_BEFORE_MS,
      end: 18 * HOUR + WINDOW_AFTER_MS,
    });
    expect(trackingWindow({ ...base, delayMin: 60, status: 'active' })?.end).toBe(19 * HOUR + WINDOW_AFTER_MS);
  });

  it('ignores a negative delay and has no window for finished flights', () => {
    expect(trackingWindow({ ...base, delayMin: -20, status: 'scheduled' })?.end).toBe(18 * HOUR + WINDOW_AFTER_MS);
    for (const status of ['landed', 'cancelled', 'diverted'] as const) {
      expect(trackingWindow({ ...base, status })).toBeNull();
    }
  });
});

describe('nextPollDelayMs', () => {
  it('never goes under the 120 s in-flight floor and doubles per failure up to the cap', () => {
    expect(AIRBORNE_INTERVAL_MS).toBeGreaterThanOrEqual(MIN_AIRBORNE_INTERVAL_MS);
    expect(nextPollDelayMs('airborne', 0)).toBe(AIRBORNE_INTERVAL_MS);
    expect(nextPollDelayMs('ground', 0)).toBe(GROUND_INTERVAL_MS);
    expect(nextPollDelayMs('airborne', 1)).toBe(2 * AIRBORNE_INTERVAL_MS);
    expect(nextPollDelayMs('airborne', 2)).toBe(4 * AIRBORNE_INTERVAL_MS);
    expect(nextPollDelayMs('airborne', 50)).toBe(BACKOFF_MAX_MS);
    expect(nextPollDelayMs('ground', -3)).toBe(GROUND_INTERVAL_MS);
  });
});

describe('nextUtcMidnight and isLiveFresh', () => {
  it('returns the start of the next UTC day', () => {
    expect(nextUtcMidnight(Date.UTC(2026, 5, 15, 23, 59, 59))).toBe(Date.UTC(2026, 5, 16));
    expect(nextUtcMidnight(Date.UTC(2026, 5, 16))).toBe(Date.UTC(2026, 5, 17));
  });

  it('is fresh up to 10 minutes and never for the future or NaN', () => {
    expect(isLiveFresh(1000, 1000 + LIVE_FRESH_MS)).toBe(true);
    expect(isLiveFresh(1000, 1001 + LIVE_FRESH_MS)).toBe(false);
    expect(isLiveFresh(2000, 1000)).toBe(false);
    expect(isLiveFresh(Number.NaN, 1000)).toBe(false);
  });
});

describe('isPlausiblePosition', () => {
  it('accepts a point near the route and rejects another continent', () => {
    expect(isPlausiblePosition({ lat: 52, lon: -30 }, CDG, JFK)).toBe(true);
    expect(isPlausiblePosition({ lat: -33.9, lon: 151.2 }, CDG, JFK)).toBe(false);
  });
});

describe('estimateDelayMinutes', () => {
  const schedDep = 0;
  const schedArr = 8 * HOUR;
  const cruise = { lat: 52, lon: -30, altitudeFt: 36_000, groundSpeedKt: 480 };

  it('projects the arrival from the remaining distance in cruise', () => {
    const remainingKm = haversineKm(cruise.lat, cruise.lon, JFK.lat, JFK.lon);
    const nowMs = schedArr + 25 * 60_000 - (remainingKm / (480 * 1.852)) * HOUR;
    expect(estimateDelayMinutes({ schedDep, schedArr, actualDep: 0, nowMs, position: cruise, destination: JFK })).toBe(
      25,
    );
  });

  it('falls back to the departure delay outside cruise, and to 0 when not departed', () => {
    const climb = { ...cruise, altitudeFt: 9000, groundSpeedKt: 300 };
    const common = { schedDep, schedArr, nowMs: 1000, destination: JFK };
    expect(estimateDelayMinutes({ ...common, actualDep: 25 * 60_000, position: climb })).toBe(25);
    expect(estimateDelayMinutes({ ...common, actualDep: -10 * 60_000, position: climb })).toBe(-10);
    expect(estimateDelayMinutes({ ...common, actualDep: null, position: climb })).toBe(0);
  });

  it('ignores the ETA when the destination is near (descent)', () => {
    const near = { lat: 41, lon: -74.5, altitudeFt: 30_000, groundSpeedKt: 420 };
    expect(
      estimateDelayMinutes({
        schedDep,
        schedArr,
        actualDep: 12 * 60_000,
        nowMs: 1000,
        position: near,
        destination: JFK,
      }),
    ).toBe(12);
  });
});

describe('needsLiveRefresh', () => {
  const now = Date.UTC(2026, 5, 15, 12);
  const at = (min: number) => new Date(now + min * 60_000).toISOString();
  it('is true for a flight in the air or leaving within the hour, false otherwise', () => {
    expect(needsLiveRefresh([{ status: 'active', scheduledDeparture: at(-600) }], now)).toBe(true);
    expect(needsLiveRefresh([{ status: 'scheduled', scheduledDeparture: at(59) }], now)).toBe(true);
    expect(needsLiveRefresh([{ status: 'scheduled', scheduledDeparture: at(-30) }], now)).toBe(true);
    expect(needsLiveRefresh([{ status: 'scheduled', scheduledDeparture: at(61) }], now)).toBe(false);
    expect(
      needsLiveRefresh(
        [
          { status: 'landed', scheduledDeparture: at(-30) },
          { status: 'cancelled', scheduledDeparture: at(10) },
        ],
        now,
      ),
    ).toBe(false);
    expect(needsLiveRefresh([], now)).toBe(false);
  });
});
