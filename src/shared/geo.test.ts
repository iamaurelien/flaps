import { describe, expect, it } from 'vitest';
import { EARTH_RADIUS_KM, haversineKm, kmToMi, kmToNmi } from './geo.ts';

const withinHalfPercent = (actual: number, expected: number) =>
  expect(Math.abs(actual - expected) / expected).toBeLessThan(0.005);

describe('haversineKm', () => {
  it('returns 0 for the same point and is symmetric', () => {
    expect(haversineKm(48.85, 2.35, 48.85, 2.35)).toBe(0);
    expect(haversineKm(49.009, 2.554, 40.639, -73.779)).toBe(haversineKm(40.639, -73.779, 49.009, 2.554));
  });

  it('computes antipodes as half a meridian (~20 015 km)', () => {
    expect(haversineKm(0, 0, 0, 180)).toBeCloseTo(Math.PI * EARTH_RADIUS_KM, 6);
    withinHalfPercent(haversineKm(0, 0, 0, 180), 20_015);
  });

  it('crosses the antimeridian (AKL→HNL ≈ 7 089 km)', () => {
    withinHalfPercent(haversineKm(-37.012, 174.786, 21.318, -157.926), 7_089);
  });

  it('stays within 0.5 % of CDG→JFK (5 834 km)', () => {
    withinHalfPercent(haversineKm(49.009, 2.5541, 40.6394, -73.7793), 5_834);
  });

  it('converts kilometres to nautical miles and statute miles', () => {
    expect(kmToNmi(1.852)).toBeCloseTo(1, 9);
    expect(kmToMi(1.609344)).toBeCloseTo(1, 9);
    expect(kmToNmi(5_834)).toBeCloseTo(3_150, 0);
  });
});
