import { describe, expect, it } from 'vitest';
import type { AirportRef, Flight } from './flights.ts';
import { cameraForFlightList, computeGlobeCamera, GLOBE_MAX_ZOOM, GLOBE_MIN_ZOOM } from './globeCamera.ts';

const VP = { width: 390, height: 844 };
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
});
