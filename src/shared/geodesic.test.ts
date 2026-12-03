import { describe, expect, it } from 'vitest';
import { haversineKm } from './geo.ts';
import type { ArcGeometry, LonLat } from './geodesic.ts';
import { cross, dot, greatCircle, toUnitVec } from './geodesic.ts';

function flattenSegments(geom: ArcGeometry): LonLat[][] {
  return geom.type === 'LineString' ? [geom.coordinates] : geom.coordinates;
}

function polylineLengthKm(geom: ArcGeometry): number {
  let total = 0;
  for (const seg of flattenSegments(geom)) {
    for (let i = 1; i < seg.length; i++) {
      total += haversineKm(seg[i - 1]![1], seg[i - 1]![0], seg[i]![1], seg[i]![0]);
    }
  }
  return total;
}

function maxTripleProduct(a: LonLat, b: LonLat, geom: ArcGeometry): number {
  const n = cross(toUnitVec(a), toUnitVec(b));
  let max = 0;
  for (const seg of flattenSegments(geom)) {
    for (const pt of seg) {
      const val = Math.abs(dot(n, toUnitVec(pt)));
      if (val > max) max = val;
    }
  }
  return max;
}

describe('greatCircle', () => {
  it('matches haversine within 0.1% and keeps all points on the great circle (CDG -> JFK)', () => {
    const cdg: LonLat = [2.55, 49.0097];
    const jfk: LonLat = [-73.7789, 40.6413];
    const geom = greatCircle(cdg, jfk);
    expect(geom.type).toBe('LineString');
    const expected = haversineKm(cdg[1], cdg[0], jfk[1], jfk[0]);
    const actual = polylineLengthKm(geom);
    expect(Math.abs(actual - expected) / expected).toBeLessThan(0.001);
    expect(maxTripleProduct(cdg, jfk, geom)).toBeLessThan(1e-9);
    if (geom.type === 'LineString') {
      expect(geom.coordinates.length).toBeGreaterThanOrEqual(9);
      expect(geom.coordinates.length).toBeLessThanOrEqual(129);
    }
  });

  it('splits antimeridian routes (AKL -> HNL and NRT -> SFO) into MultiLineString with matching cut latitude', () => {
    const routes: Array<[LonLat, LonLat]> = [
      [
        [174.792, -37.008],
        [-157.922, 21.3187],
      ], // AKL -> HNL
      [
        [140.386, 35.7647],
        [-122.375, 37.619],
      ], // NRT -> SFO
    ];
    for (const [a, b] of routes) {
      const geom = greatCircle(a, b);
      expect(geom.type).toBe('MultiLineString');
      if (geom.type !== 'MultiLineString') continue;
      expect(geom.coordinates.length).toBe(2);
      const [s0, s1] = geom.coordinates;
      const exit = s0![s0!.length - 1]!;
      const enter = s1![0]!;
      expect(Math.abs(exit[0])).toBe(180);
      expect(enter[0]).toBe(-exit[0]);
      expect(exit[1]).toBeCloseTo(enter[1], 10);
      for (const seg of geom.coordinates) {
        for (let i = 1; i < seg.length; i++) {
          expect(Math.abs(seg[i]![0] - seg[i - 1]![0])).toBeLessThanOrEqual(180);
        }
      }
      const expected = haversineKm(a[1], a[0], b[1], b[0]);
      expect(Math.abs(polylineLengthKm(geom) - expected) / expected).toBeLessThan(0.001);
      expect(maxTripleProduct(a, b, geom)).toBeLessThan(1e-9);
    }
  });

  it('handles d = 0 (2 points) and quasi-antipodes (through the pole)', () => {
    const same = greatCircle([2.55, 49.01], [2.55, 49.01]);
    expect(same).toEqual({
      type: 'LineString',
      coordinates: [
        [2.55, 49.01],
        [2.55, 49.01],
      ],
    });

    const a: LonLat = [0, 0];
    const b: LonLat = [180, 0];
    const anti = greatCircle(a, b);
    const allPts = flattenSegments(anti).flat();
    expect(allPts.some(([, lat]) => lat > 85)).toBe(true);
    const expected = haversineKm(0, 0, 0, 180);
    expect(Math.abs(polylineLengthKm(anti) - expected) / expected).toBeLessThan(0.001);
  });
});
