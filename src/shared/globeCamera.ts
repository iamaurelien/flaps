import type { Flight, FlightList } from './flights.ts';
import type { LonLat } from './geodesic.ts';
import { dot, fromUnitVec, norm, toUnitVec } from './geodesic.ts';

export interface CameraViewport {
  width: number;
  height: number;
}

export interface CameraPadding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface GlobeCameraTarget {
  center: LonLat;
  zoom: number;
}

export const GLOBE_MIN_ZOOM = 0.3;
export const GLOBE_MAX_ZOOM = 6;
const DEFAULT_CAMERA: GlobeCameraTarget = { center: [10, 28], zoom: 1.3 };
const RAD = Math.PI / 180;

export function flightEndpoints(flight: Flight): [LonLat, LonLat] {
  const end = flight.divertedTo ?? flight.destination;
  return [
    [flight.origin.lon, flight.origin.lat],
    [end.lon, end.lat],
  ];
}

/** Computes spherical-centroid center and zoom for a set of points on a globe. */
export function computeGlobeCamera(
  points: readonly LonLat[],
  viewport: CameraViewport,
  padding: CameraPadding,
  fallback?: LonLat,
): GlobeCameraTarget {
  if (points.length === 0) return DEFAULT_CAMERA;

  const vecs = points.map(toUnitVec);
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (const [x, y, z] of vecs) {
    sx += x;
    sy += y;
    sz += z;
  }
  const n = vecs.length;
  const mean: readonly [number, number, number] = [sx / n, sy / n, sz / n];
  const meanNorm = norm(mean);

  let centerVec: readonly [number, number, number];
  let center: LonLat;
  if (meanNorm < 0.2) {
    center = fallback ?? points[points.length - 1]!;
    centerVec = toUnitVec(center);
  } else {
    centerVec = [mean[0] / meanNorm, mean[1] / meanNorm, mean[2] / meanNorm];
    center = fromUnitVec(centerVec);
  }

  let theta = 0;
  for (const v of vecs) {
    const ang = Math.acos(Math.max(-1, Math.min(1, dot(centerVec, v))));
    if (ang > theta) theta = ang;
  }

  const usableW = Math.max(1, viewport.width - padding.left - padding.right);
  const usableH = Math.max(1, viewport.height - padding.top - padding.bottom);
  const halfMin = Math.min(usableW, usableH) / 2;
  const sinTheta = Math.sin(Math.min(Math.max(theta, 1e-4), Math.PI / 2));
  const rPx = halfMin / sinTheta;
  const cosLat = Math.max(Math.cos(center[1] * RAD), 0.1);
  const rawZoom = Math.log2((2 * Math.PI * rPx * cosLat) / 512);
  const zoom = Math.max(GLOBE_MIN_ZOOM, Math.min(GLOBE_MAX_ZOOM, rawZoom));

  return { center, zoom };
}

/** Picks endpoints and fallback (active flight or latest flight) from a FlightList. */
export function cameraForFlightList(
  list: FlightList,
  viewport: CameraViewport,
  padding: CameraPadding,
): { target: GlobeCameraTarget; points: LonLat[] } {
  const all = [...list.upcoming, ...list.past].filter((f) => f.status !== 'cancelled');
  const points: LonLat[] = [];
  for (const f of all) {
    const [a, b] = flightEndpoints(f);
    points.push(a, b);
  }
  const active = list.upcoming.find((f) => f.status === 'active');
  const refFlight = active ?? list.upcoming[0] ?? list.past[0];
  let fallback: LonLat | undefined;
  if (refFlight) {
    const [a, b] = flightEndpoints(refFlight);
    const va = toUnitVec(a);
    const vb = toUnitVec(b);
    const mid: readonly [number, number, number] = [va[0] + vb[0], va[1] + vb[1], va[2] + vb[2]];
    const mNorm = norm(mid);
    fallback = mNorm > 1e-6 ? fromUnitVec([mid[0] / mNorm, mid[1] / mNorm, mid[2] / mNorm]) : a;
  }
  return { target: computeGlobeCamera(points, viewport, padding, fallback), points };
}
