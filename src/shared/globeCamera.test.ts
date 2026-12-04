import { describe, expect, it } from 'vitest';
import type { AirportRef, Flight } from './flights.ts';
import { type LonLat, toUnitVec } from './geodesic.ts';
import {
  cameraForFlightList,
  computeGlobeCamera,
  computeOverviewMaxZoom,
  GLOBE_MAX_ZOOM,
  GLOBE_MIN_ZOOM,
  GLOBE_OVERVIEW_MAX_ZOOM,
  globeScreenRadiusPx,
  globeZoomForScreenRadius,
  OVERVIEW_TARGET_DIAMETER_RATIO,
  overviewFitStats,
  projectGlobeOffset,
} from './globeCamera.ts';

const VP_MOBILE = { width: 390, height: 844 };
const VP_DESKTOP = { width: 1280, height: 800 };
const VP = VP_MOBILE;
const PAD = { top: 80, right: 24, bottom: 96, left: 24 };

function ap(iata: string, lat: number, lon: number): AirportRef {
  return { iata, icao: iata, name: iata, city: iata, country: 'XX', lat, lon, tz: 'UTC' };
}

function flight(id: string, o: AirportRef, d: AirportRef, status: Flight['status'] = 'scheduled'): Flight {
  return {
    id,
    tripId: null,
    flightNumber: id,
    airline: { iata: 'AF', name: 'Air France' },
    flightDate: '2026-06-15',
    origin: o,
    destination: d,
    divertedTo: null,
    scheduledDeparture: '2026-06-15T10:00:00.000Z',
    scheduledArrival: '2026-06-15T14:00:00.000Z',
    actualDeparture: null,
    actualArrival: null,
    delayMinutes: 0,
    status,
    source: 'fake',
    distanceKm: 500,
    arrivalDayOffset: 0,
    live: null,
  };
}

describe('globeCamera', () => {
  it('centers on a single flight and clamps zoom within [0.3, 6]', () => {
    const cam = computeGlobeCamera(
      [
        [2.55, 49.01],
        [-0.45, 51.47],
      ],
      VP,
      PAD,
    );
    expect(cam.center[0]).toBeGreaterThan(-1);
    expect(cam.center[0]).toBeLessThan(3);
    expect(cam.center[1]).toBeGreaterThan(49);
    expect(cam.center[1]).toBeLessThan(52);
    expect(cam.zoom).toBeGreaterThanOrEqual(GLOBE_MIN_ZOOM);
    expect(cam.zoom).toBeLessThanOrEqual(GLOBE_MAX_ZOOM);
  });

  it('zooms out for globally spread flights', () => {
    const spread = computeGlobeCamera(
      [
        [2.55, 49.01],
        [-73.78, 40.64],
        [139.78, 35.55],
        [151.18, -33.95],
      ],
      VP,
      PAD,
    );
    const local = computeGlobeCamera(
      [
        [2.55, 49.01],
        [4.76, 52.31],
      ],
      VP,
      PAD,
    );
    expect(spread.zoom).toBeLessThan(local.zoom);
    expect(spread.zoom).toBeGreaterThanOrEqual(GLOBE_MIN_ZOOM);
  });

  it('falls back to active flight or provided fallback when centroid norm < 0.2', () => {
    const fallback: readonly [number, number] = [-35, 45];
    const antipodal = computeGlobeCamera(
      [
        [0, 0],
        [180, 0],
        [90, 0],
        [-90, 0],
      ],
      VP,
      PAD,
      fallback,
    );
    expect(antipodal.center).toEqual(fallback);

    const active = flight('AF1234', ap('CDG', 49.01, 2.55), ap('JFK', 40.64, -73.78), 'active');
    const opp = flight('ZZ1', ap('A', -49.01, -177.45), ap('B', -40.64, 106.22), 'landed');
    const { target } = cameraForFlightList({ upcoming: [active], past: [opp] }, VP, PAD);
    expect(target.center[1]).toBeGreaterThan(40);
    expect(target.zoom).toBeGreaterThanOrEqual(GLOBE_MIN_ZOOM);
  });

  it('returns default camera when there are no flights', () => {
    const { target, points } = cameraForFlightList({ upcoming: [], past: [] }, VP, PAD);
    expect(points).toEqual([]);
    expect(target).toEqual({ center: [10, 28], zoom: 1.3 });
  });

  it('caps overview zoom for flights concentrated in Europe on 390x844 and 1280x800 so the limb stays visible', () => {
    const mad = ap('MAD', 40.47, -3.57);
    const bcn = ap('BCN', 41.3, 2.08);
    const agp = ap('AGP', 36.67, -4.5);
    const lis = ap('LIS', 38.77, -9.13);
    const cdg = ap('CDG', 49.01, 2.55);
    const lhr = ap('LHR', 51.47, -0.45);
    const fco = ap('FCO', 41.8, 12.24);
    const europeList = {
      upcoming: [flight('IB1', mad, bcn), flight('IB2', mad, agp)],
      past: [flight('AF1', cdg, lhr, 'landed'), flight('IB3', mad, lis, 'landed'), flight('AZ1', mad, fco, 'landed')],
    };

    for (const vp of [VP_MOBILE, VP_DESKTOP]) {
      const { target, maxZoom } = cameraForFlightList(europeList, vp, PAD);
      expect(maxZoom).toBeLessThanOrEqual(GLOBE_OVERVIEW_MAX_ZOOM);
      expect(target.zoom).toBeCloseTo(maxZoom, 5);
      // Apparent sphere radius must stay comfortably smaller than half the longest viewport side so the limb is visible.
      const radiusPx = globeScreenRadiusPx(target.zoom, target.center[1], vp.height);
      expect(radiusPx).toBeLessThan(Math.max(vp.width, vp.height) * 0.4);
    }

    const mobile = cameraForFlightList(europeList, VP_MOBILE, PAD);
    const desktop = cameraForFlightList(europeList, VP_DESKTOP, PAD);
    expect(mobile.maxZoom).toBeLessThanOrEqual(2.2);
    expect(desktop.maxZoom).toBeGreaterThan(mobile.maxZoom);
    expect(desktop.maxZoom).toBeLessThanOrEqual(GLOBE_OVERVIEW_MAX_ZOOM);

    // Single short flight: overview stays capped, while direct focus (flyTo) may zoom closer.
    const shortList = { upcoming: [flight('IB1', mad, bcn)], past: [] };
    const shortOverview = cameraForFlightList(shortList, VP_MOBILE, PAD);
    const shortFocus = computeGlobeCamera(
      [
        [mad.lon, mad.lat],
        [bcn.lon, bcn.lat],
      ],
      VP_MOBILE,
      PAD,
    );
    expect(shortOverview.target.zoom).toBeLessThanOrEqual(shortOverview.maxZoom);
    expect(shortFocus.zoom).toBeGreaterThan(shortOverview.target.zoom + 1);
  });

  it('frames intercontinental flights below the overview cap on both 390x844 and 1280x800', () => {
    const mad = ap('MAD', 40.47, -3.57);
    const bcn = ap('BCN', 41.3, 2.08);
    const jfk = ap('JFK', 40.64, -73.78);
    const hnd = ap('HND', 35.55, 139.78);
    const intercontinental = {
      upcoming: [flight('IB6251', mad, jfk, 'active'), flight('IB1', mad, bcn)],
      past: [flight('IB6801', mad, hnd, 'landed')],
    };

    for (const vp of [VP_MOBILE, VP_DESKTOP]) {
      const { target, maxZoom, activePoints } = cameraForFlightList(intercontinental, vp, PAD);
      expect(target.zoom).toBeGreaterThanOrEqual(GLOBE_MIN_ZOOM);
      expect(target.zoom).toBeLessThan(maxZoom);
      expect(activePoints).toHaveLength(2);
    }
  });

  it('re-centers on the active flight when past flights cluster on the opposite hemisphere', () => {
    const cdg = ap('CDG', 49.01, 2.55);
    const jfk = ap('JFK', 40.64, -73.78);
    const syd = ap('SYD', -33.95, 151.18);
    const akl = ap('AKL', -37.01, 174.79);
    const mel = ap('MEL', -37.67, 144.84);
    const list = {
      upcoming: [flight('AF1234', cdg, jfk, 'active')],
      past: [
        flight('QF1', syd, akl, 'landed'),
        flight('QF2', syd, mel, 'landed'),
        flight('QF3', mel, akl, 'landed'),
        flight('QF4', syd, akl, 'landed'),
      ],
    };
    const { target, maxZoom } = cameraForFlightList(list, VP_MOBILE, PAD);
    // Center moves to the northern Atlantic (CDG->JFK midpoint ~ [-39, 51]) rather than Oceania.
    expect(target.center[1]).toBeGreaterThan(35);
    expect(target.center[0]).toBeLessThan(0);
    expect(target.zoom).toBeLessThanOrEqual(maxZoom);
  });

  it('keeps camera latitude below the polar apex on wide east-west flights so geodesic arcs bow visibly', () => {
    const cdgJfk = computeGlobeCamera(
      [
        [2.55, 49.01],
        [-73.78, 40.64],
      ],
      VP_MOBILE,
      PAD,
    );
    // Great-circle apex is ~51.3°N; camera stays clearly south of it (~41°N) so the arch bows north.
    expect(cdgJfk.center[1]).toBeLessThan(45);
    expect(cdgJfk.center[1]).toBeGreaterThan(35);

    const madHnd = computeGlobeCamera(
      [
        [-3.57, 40.47],
        [139.78, 35.55],
      ],
      VP_MOBILE,
      PAD,
    );
    // Great-circle apex is ~65.5°N; camera stays around 30°N instead of shooting into the Arctic.
    expect(madHnd.center[1]).toBeLessThan(38);
    expect(madHnd.center[1]).toBeGreaterThan(22);
  });

  it('computes overview cap (~2.2 mobile / ~2.8 desktop at equator) and MapLibre perspective screen radius', () => {
    expect(computeOverviewMaxZoom(VP_MOBILE, 0)).toBeGreaterThan(2.1);
    expect(computeOverviewMaxZoom(VP_MOBILE, 0)).toBeLessThanOrEqual(2.25);
    expect(computeOverviewMaxZoom(VP_DESKTOP, 0)).toBeGreaterThan(2.7);
    expect(computeOverviewMaxZoom(VP_DESKTOP, 0)).toBeLessThanOrEqual(GLOBE_OVERVIEW_MAX_ZOOM);
    // Default camera (zoom 1.3, 28°N) on 390x844 has apparent sphere radius ~195 px (diameter ~390 px).
    expect(globeScreenRadiusPx(1.3, 28, 844)).toBeCloseTo(195, 0);
  });

  it('inverts globeScreenRadiusPx and projects the camera center at the origin', () => {
    for (const lat of [0, 28, 60]) {
      const zoom = globeZoomForScreenRadius(181, lat, 844);
      expect(globeScreenRadiusPx(zoom, lat, 844)).toBeCloseTo(181, 3);
    }
    const c = toUnitVec([10, 40]);
    const origin = projectGlobeOffset(c, c, 1.2, 40, 844);
    expect(origin.x).toBeCloseTo(0, 6);
    expect(origin.y).toBeCloseTo(0, 6);
    expect(origin.visible).toBe(true);
    const behind = projectGlobeOffset(c, toUnitVec([-170, -40]), 1.2, 40, 844);
    expect(behind.visible).toBe(false);
    // A point due north of the center is drawn above it, due east to its right.
    expect(projectGlobeOffset(c, toUnitVec([10, 50]), 1.2, 40, 844).y).toBeLessThan(0);
    expect(projectGlobeOffset(c, toUnitVec([20, 40]), 1.2, 40, 844).x).toBeGreaterThan(0);
  });

  it('fills ~93 % of the width on a wide transatlantic overview without cropping any visible endpoint', () => {
    // Endpoints of the 12 fake flights: north-Atlantic routes plus Pacific and Asia legs behind the limb.
    const airports: Record<string, LonLat> = {
      CDG: [2.5541, 49.009],
      JFK: [-73.7793, 40.6394],
      FRA: [8.5584, 50.0267],
      EWR: [-74.1705, 40.6894],
      LIS: [-9.1359, 38.7813],
      AKL: [174.7863, -37.012],
      HNL: [-157.9257, 21.3184],
      ZRH: [8.5481, 47.4581],
      SFO: [-122.3748, 37.6198],
      LHR: [-0.4599, 51.4707],
      LAX: [-118.408, 33.9425],
      MAD: [-3.5722, 40.4934],
      BOS: [-71.0079, 42.362],
      SIN: [103.994, 1.3502],
      PER: [115.967, -31.9403],
    };
    const points = Object.values(airports);
    const before = computeGlobeCamera(points, VP_MOBILE, PAD);
    const target = computeGlobeCamera(points, VP_MOBILE, PAD, undefined, { overview: true });
    const ratio = (t: { zoom: number; center: LonLat }) =>
      (2 * globeScreenRadiusPx(t.zoom, t.center[1], VP_MOBILE.height)) / VP_MOBILE.width;
    expect(ratio(before)).toBeLessThan(0.8);
    expect(ratio(target)).toBeGreaterThanOrEqual(0.9);
    expect(ratio(target)).toBeLessThanOrEqual(OVERVIEW_TARGET_DIAMETER_RATIO + 1e-6);

    const centerVec = toUnitVec(target.center);
    for (const [iata, pt] of Object.entries(airports)) {
      const p = projectGlobeOffset(centerVec, toUnitVec(pt), target.zoom, target.center[1], VP_MOBILE.height);
      if (!p.visible) continue;
      expect(Math.abs(p.x), `${iata} x`).toBeLessThanOrEqual((VP_MOBILE.width - PAD.left - PAD.right) / 2);
      expect(Math.abs(p.y), `${iata} y`).toBeLessThanOrEqual((VP_MOBILE.height - PAD.top - PAD.bottom) / 2);
    }
    // Every north-Atlantic airport (including the US west coast) stays on the visible face, off the limb.
    for (const iata of ['CDG', 'JFK', 'FRA', 'EWR', 'LIS', 'ZRH', 'SFO', 'LHR', 'LAX', 'MAD', 'BOS']) {
      const pt = airports[iata] as LonLat;
      const p = projectGlobeOffset(centerVec, toUnitVec(pt), target.zoom, target.center[1], VP_MOBILE.height);
      expect(p.visible, iata).toBe(true);
      expect(p.radial, iata).toBeLessThanOrEqual(p.silhouette * 0.92 + 1e-6);
    }
    // Camera stays south of the CDG-JFK great-circle apex (~51°N) so arcs keep bowing.
    expect(target.center[1]).toBeLessThan(51);
  });

  it('keeps single-flight and Europe-only overviews at their capped framing and the empty list on the default camera', () => {
    const cdg = ap('CDG', 49.01, 2.55);
    const jfk = ap('JFK', 40.64, -73.78);
    const lys = ap('LYS', 45.73, 5.09);
    const single = cameraForFlightList({ upcoming: [flight('AF1', cdg, jfk)], past: [] }, VP_MOBILE, PAD);
    const short = cameraForFlightList({ upcoming: [flight('AF2', cdg, lys)], past: [] }, VP_MOBILE, PAD);
    expect(short.target.zoom).toBeCloseTo(short.maxZoom, 5);
    // One transatlantic flight is framed as before: midpoint-centered, fully visible, in the padded frame.
    const centerVec = toUnitVec(single.target.center);
    for (const a of [cdg, jfk]) {
      const p = projectGlobeOffset(
        centerVec,
        toUnitVec([a.lon, a.lat]),
        single.target.zoom,
        single.target.center[1],
        844,
      );
      expect(p.visible).toBe(true);
      expect(Math.abs(p.x)).toBeLessThanOrEqual((VP_MOBILE.width - PAD.left - PAD.right) / 2);
    }
    expect(single.target).toEqual(computeGlobeCamera(single.points, VP_MOBILE, PAD, undefined, { overview: true }));
    expect(cameraForFlightList({ upcoming: [], past: [] }, VP_MOBILE, PAD).target).toEqual({
      center: [10, 28],
      zoom: 1.3,
    });
  });

  it('bounds the worst-case cost of the overview lift on 400 endpoints', () => {
    // Worst case: endpoints all around the equator. Nothing fits the limb clearance, so every recenter
    // candidate used to be scanned from its ceiling down to the minimum zoom (~190 ms on 390x844 and
    // ~320 ms on 1280x800 before the bound).
    const ring: LonLat[] = Array.from({ length: 400 }, (_, i) => [-180 + (360 * i) / 400, 0]);
    // Many random endpoints in a mid-latitude band: the scan runs for real on a fit that exists.
    let seed = 20260615;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    const band: LonLat[] = Array.from({ length: 400 }, () => [-100 + rnd() * 140, 20 + rnd() * 40]);
    // A deterministic counter instead of a wall-clock budget (coverage instrumentation makes timing flaky).
    // Measured today: ≤ 1.0 M evaluations (deterministic); without the bounds the 390x844 ring alone needs 2.1 M.
    const MAX_POINT_EVALS = 1_500_000;
    for (const vp of [VP_MOBILE, VP_DESKTOP]) {
      for (const [name, points] of [
        ['ring', ring],
        ['band', band],
      ] as const) {
        overviewFitStats.pointEvals = 0;
        const t = performance.now();
        computeGlobeCamera(points, vp, PAD, undefined, { overview: true });
        const ms = performance.now() - t;
        expect(overviewFitStats.pointEvals, `${name} ${vp.width}x${vp.height}`).toBeLessThan(MAX_POINT_EVALS);
        // Loose sanity bound on top of the counter (the unbounded scan took 190-320 ms).
        expect(ms, `${name} ${vp.width}x${vp.height} ms`).toBeLessThan(100);
      }
    }
  });
});
