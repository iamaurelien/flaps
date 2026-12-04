import { describe, expect, it } from 'vitest';
import { haversineKm } from './geo.ts';
import type { ArcGeometry, LonLat } from './geodesic.ts';
import {
  ARC_MAX_POINTS,
  ARC_MIN_POINTS,
  ARC_TARGET_SEGMENT_KM,
  cross,
  dot,
  greatCircle,
  greatCircleSteps,
  toUnitVec,
} from './geodesic.ts';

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
      expect(geom.coordinates.length).toBeGreaterThanOrEqual(ARC_MIN_POINTS);
      expect(geom.coordinates.length).toBeLessThanOrEqual(ARC_MAX_POINTS);
    }
  });

  it('uses adaptive density (min 64 pts, <= 60 km target segment, capped at 256 pts)', () => {
    const mad: LonLat = [-3.5676, 40.4719];
    const bcn: LonLat = [2.0785, 41.2971];
    const jfk: LonLat = [-73.7789, 40.6413];
    const hnd: LonLat = [139.7798, 35.5523];

    const short = greatCircle(mad, bcn);
    expect(short.type).toBe('LineString');
    if (short.type === 'LineString') {
      expect(short.coordinates.length).toBe(ARC_MIN_POINTS);
    }

    const transatlantic = greatCircle(mad, jfk);
    expect(transatlantic.type).toBe('LineString');
    if (transatlantic.type === 'LineString') {
      const dist = haversineKm(mad[1], mad[0], jfk[1], jfk[0]);
      expect(transatlantic.coordinates.length).toBe(greatCircleSteps(dist) + 1);
      expect(transatlantic.coordinates.length).toBeGreaterThan(ARC_MIN_POINTS);
      for (let i = 1; i < transatlantic.coordinates.length; i++) {
        const a = transatlantic.coordinates[i - 1];
        const b = transatlantic.coordinates[i];
        expect(a && b).toBeTruthy();
        if (a && b) expect(haversineKm(a[1], a[0], b[1], b[0])).toBeLessThanOrEqual(ARC_TARGET_SEGMENT_KM + 1);
      }
    }

    const longHaul = greatCircle(mad, hnd);
    expect(longHaul.type).toBe('LineString');
    if (longHaul.type === 'LineString') {
      const dist = haversineKm(mad[1], mad[0], hnd[1], hnd[0]);
      expect(longHaul.coordinates.length).toBe(greatCircleSteps(dist) + 1);
      expect(longHaul.coordinates.length).toBeLessThanOrEqual(ARC_MAX_POINTS);
      for (let i = 1; i < longHaul.coordinates.length; i++) {
        const a = longHaul.coordinates[i - 1];
        const b = longHaul.coordinates[i];
        expect(a && b).toBeTruthy();
        if (a && b) expect(haversineKm(a[1], a[0], b[1], b[0])).toBeLessThanOrEqual(ARC_TARGET_SEGMENT_KM + 1);
      }
    }

    // Half-circumference (~20 015 km) stays capped at ARC_MAX_POINTS (segment ~78.5 km <= 80 km).
    expect(greatCircleSteps(20_015) + 1).toBe(ARC_MAX_POINTS);
  });

  it('bends long-haul routes (MAD -> JFK and MAD -> HND) clearly poleward vs a straight chord', () => {
    const mad: LonLat = [-3.5676, 40.4719];
    const jfk: LonLat = [-73.7789, 40.6413];
    const hnd: LonLat = [139.7798, 35.5523];

    const madJfk = greatCircle(mad, jfk);
    expect(madJfk.type).toBe('LineString');
    if (madJfk.type === 'LineString') {
      const mid = madJfk.coordinates[Math.floor(madJfk.coordinates.length / 2)];
      expect(mid).toBeDefined();
      const chordMidLat = (mad[1] + jfk[1]) / 2;
      if (mid) expect(mid[1] - chordMidLat).toBeGreaterThan(5);
    }

    const madHnd = greatCircle(mad, hnd);
    expect(madHnd.type).toBe('LineString');
    if (madHnd.type === 'LineString') {
      const mid = madHnd.coordinates[Math.floor(madHnd.coordinates.length / 2)];
      expect(mid).toBeDefined();
      const chordMidLat = (mad[1] + hnd[1]) / 2;
      if (mid) expect(mid[1] - chordMidLat).toBeGreaterThan(25);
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
