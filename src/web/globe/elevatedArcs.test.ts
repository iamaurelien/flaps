import { describe, expect, it } from 'vitest';
import { greatCircle } from '../../shared/geodesic.ts';
import {
  arcElevationMeters,
  buildElevatedArcsMesh,
  DEFAULT_ARC_ALTITUDE_M,
  lonLatAltToGlobeVec3,
  parseHexRgba,
} from './elevatedArcs.ts';

describe('elevatedArcs geometry', () => {
  it('lifts arcs smoothly to constant cruise altitude at midpoint and lands at 0 m on endpoints', () => {
    expect(arcElevationMeters(0, 5834)).toBe(0);
    expect(arcElevationMeters(1, 5834)).toBeCloseTo(0, 6);
    expect(arcElevationMeters(0.5, 5834)).toBe(DEFAULT_ARC_ALTITUDE_M);
    expect(arcElevationMeters(0.5, 10800)).toBe(DEFAULT_ARC_ALTITUDE_M);
    // Short European hop scales down proportionally rather than spiking vertically.
    const shortPeak = arcElevationMeters(0.5, 500);
    expect(shortPeak).toBeGreaterThan(40_000);
    expect(shortPeak).toBeLessThan(DEFAULT_ARC_ALTITUDE_M);
  });

  it('maps elevated coordinates radially outside the unit sphere and builds seamless antimeridian ribbons', () => {
    const surface = lonLatAltToGlobeVec3(0, 0, 0);
    const lifted = lonLatAltToGlobeVec3(0, 0, DEFAULT_ARC_ALTITUDE_M);
    expect(Math.hypot(...surface)).toBeCloseTo(1, 6);
    expect(Math.hypot(...lifted)).toBeGreaterThan(1.05);

    const mesh = buildElevatedArcsMesh({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          id: 'nz10',
          geometry: greatCircle([174.792, -37.008], [-157.922, 21.3187]),
          properties: { id: 'nz10', flightNumber: 'NZ10', kind: 'upcoming', origin: 'AKL', destination: 'HNL' },
        },
      ],
    });
    expect(mesh.vertexCount).toBeGreaterThan(64 * 2);
    expect(mesh.indexById.get('nz10')).toBe(0);
  });

  it('parses 3- and 6-digit hex colors with fallback', () => {
    expect(parseHexRgba('#34c0d2', [0, 0, 0])).toEqual([0x34 / 255, 0xc0 / 255, 0xd2 / 255, 1]);
    expect(parseHexRgba('#fff', [0, 0, 0])).toEqual([1, 1, 1, 1]);
    expect(parseHexRgba('invalid', [0.1, 0.2, 0.3])).toEqual([0.1, 0.2, 0.3, 1]);
  });
});
