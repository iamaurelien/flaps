import { describe, expect, it } from 'vitest';
import { haversineKm } from '../../shared/geo.ts';
import { greatCircle } from '../../shared/geodesic.ts';
import {
  arcElevationMeters,
  arcPeakAltitudeMeters,
  buildElevatedArcsMesh,
  DEFAULT_ARC_ALTITUDE_M,
  hitTestElevatedArcs,
  lonLatAltToGlobeVec3,
  parseHexRgba,
  projectGlobeVec3ToCss,
} from './elevatedArcs.ts';

describe('elevatedArcs geometry & hit-testing', () => {
  it('lifts arcs smoothly to constant cruise altitude at midpoint and lands at 0 m on endpoints', () => {
    expect(arcPeakAltitudeMeters(5834)).toBe(DEFAULT_ARC_ALTITUDE_M);
    expect(arcElevationMeters(0, 5834)).toBe(0);
    expect(arcElevationMeters(1, 5834)).toBeCloseTo(0, 6);
    expect(arcElevationMeters(0.5, 5834)).toBe(DEFAULT_ARC_ALTITUDE_M);
    expect(arcElevationMeters(0.5, 10800)).toBe(DEFAULT_ARC_ALTITUDE_M);
    // Short European hop scales down proportionally rather than spiking vertically.
    const shortPeak = arcElevationMeters(0.5, 500);
    expect(shortPeak).toBeGreaterThan(40_000);
    expect(shortPeak).toBeLessThan(DEFAULT_ARC_ALTITUDE_M);
  });

  it('uses the same altitude formula in the built mesh and builds seamless antimeridian ribbons', () => {
    const surface = lonLatAltToGlobeVec3(0, 0, 0);
    const lifted = lonLatAltToGlobeVec3(0, 0, DEFAULT_ARC_ALTITUDE_M);
    expect(Math.hypot(...surface)).toBeCloseTo(1, 6);
    expect(Math.hypot(...lifted)).toBeGreaterThan(1.05);

    const a = [174.792, -37.008] as const;
    const b = [-157.922, 21.3187] as const;
    const distKm = haversineKm(a[1], a[0], b[1], b[0]);
    const mesh = buildElevatedArcsMesh({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          id: 'nz10',
          geometry: greatCircle(a, b),
          properties: { id: 'nz10', flightNumber: 'NZ10', kind: 'upcoming', origin: 'AKL', destination: 'HNL' },
        },
      ],
    });
    expect(mesh.vertexCount).toBeGreaterThan(64 * 2);
    expect(mesh.indexById.get('nz10')).toBe(0);
    const poly = mesh.hitPolylines[0];
    expect(poly).toBeDefined();
    if (poly) {
      const count = poly.points3d.length / 3;
      const midIdx = Math.floor(count / 2);
      const o = midIdx * 3;
      const rMid = Math.hypot(poly.points3d[o] ?? 0, poly.points3d[o + 1] ?? 0, poly.points3d[o + 2] ?? 0);
      const expectedR = 1 + arcElevationMeters(midIdx / (count - 1), distKm) / 6_371_008.8;
      expect(rMid).toBeCloseTo(expectedR, 5);
    }
  });

  it('hit-tests the projected elevated ribbon, ignores back hemisphere, and prefers upcoming over past', () => {
    // Identity MVP projects unit-sphere x,y directly into NDC [-1, 1] with camera looking down +z.
    const identityMvp = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const frontClip = [0, 0, 1, 0]; // z >= 0 visible
    const vp = { width: 400, height: 400 };

    const frontMesh = buildElevatedArcsMesh({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          id: 'past-arc',
          geometry: greatCircle([-20, 10], [20, 10]),
          properties: { id: 'past-arc', flightNumber: 'P1', kind: 'past', origin: 'AAA', destination: 'BBB' },
        },
        {
          type: 'Feature',
          id: 'active-arc',
          geometry: greatCircle([-20, 10], [20, 10]),
          properties: { id: 'active-arc', flightNumber: 'A1', kind: 'active', origin: 'AAA', destination: 'BBB' },
        },
        {
          type: 'Feature',
          id: 'back-arc',
          geometry: greatCircle([160, 10], [-160, 10]),
          properties: { id: 'back-arc', flightNumber: 'B1', kind: 'upcoming', origin: 'CCC', destination: 'DDD' },
        },
      ],
    });

    const activePoly = frontMesh.hitPolylines.find((p) => p.id === 'active-arc')!;
    const midO = Math.floor(activePoly.points3d.length / 6) * 3;
    const midCss = projectGlobeVec3ToCss(
      activePoly.points3d[midO] ?? 0,
      activePoly.points3d[midO + 1] ?? 0,
      activePoly.points3d[midO + 2] ?? 0,
      identityMvp,
      frontClip,
      vp,
    );
    expect(midCss?.visible).toBe(true);
    if (midCss) {
      // Clicking on the elevated ribbon hits the active arc (winning over the overlapping past arc).
      expect(
        hitTestElevatedArcs({ x: midCss.x, y: midCss.y }, frontMesh.hitPolylines, identityMvp, frontClip, vp),
      ).toBe('active-arc');
      // Clicking within 10 px of the ribbon still hits.
      expect(
        hitTestElevatedArcs({ x: midCss.x, y: midCss.y - 10 }, frontMesh.hitPolylines, identityMvp, frontClip, vp),
      ).toBe('active-arc');
      // Clicking far away returns null.
      expect(
        hitTestElevatedArcs({ x: midCss.x, y: midCss.y + 80 }, frontMesh.hitPolylines, identityMvp, frontClip, vp),
      ).toBeNull();
    }

    // Back-hemisphere arc only: never hit even if its x,y projects to the same screen region.
    const backOnly = frontMesh.hitPolylines.filter((p) => p.id === 'back-arc');
    if (midCss) {
      expect(hitTestElevatedArcs({ x: midCss.x, y: midCss.y }, backOnly, identityMvp, frontClip, vp)).toBeNull();
    }
  });

  it('parses 3- and 6-digit hex colors with fallback', () => {
    expect(parseHexRgba('#34c0d2', [0, 0, 0])).toEqual([0x34 / 255, 0xc0 / 255, 0xd2 / 255, 1]);
    expect(parseHexRgba('#fff', [0, 0, 0])).toEqual([1, 1, 1, 1]);
    expect(parseHexRgba('invalid', [0.1, 0.2, 0.3])).toEqual([0.1, 0.2, 0.3, 1]);
  });
});
