import { describe, expect, it } from 'vitest';
import type { AirportRef, Flight } from './flights.ts';
import {
  cameraForFlightList,
  computeGlobeCamera,
  computeOverviewMaxZoom,
  GLOBE_MAX_ZOOM,
  GLOBE_MIN_ZOOM,
  GLOBE_OVERVIEW_MAX_ZOOM,
  globeScreenRadiusPx,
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
});
