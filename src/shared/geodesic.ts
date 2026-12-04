import { EARTH_RADIUS_KM } from './geo.ts';

export type LonLat = readonly [number, number];

export type ArcGeometry =
  | { type: 'LineString'; coordinates: LonLat[] }
  | { type: 'MultiLineString'; coordinates: LonLat[][] };

type Vec3 = readonly [number, number, number];

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;

/** Adaptive geodesic sampling bounds (smooth spherical curvature without hurting 200-arc perf). */
export const ARC_MIN_POINTS = 64;
export const ARC_MAX_POINTS = 256;
export const ARC_TARGET_SEGMENT_KM = 60;

export interface GreatCircleOptions {
  minPoints?: number;
  maxPoints?: number;
  targetSegmentKm?: number;
}

/** Number of spherical segments for a great-circle arc of length `distKm` (yields `steps + 1` points). */
export function greatCircleSteps(distKm: number, options?: GreatCircleOptions): number {
  const minSteps = Math.max(1, (options?.minPoints ?? ARC_MIN_POINTS) - 1);
  const maxSteps = Math.max(minSteps, (options?.maxPoints ?? ARC_MAX_POINTS) - 1);
  const targetKm = Math.max(1, options?.targetSegmentKm ?? ARC_TARGET_SEGMENT_KM);
  return Math.max(minSteps, Math.min(maxSteps, Math.ceil(distKm / targetKm)));
}

export function toUnitVec([lon, lat]: LonLat): Vec3 {
  const phi = lat * RAD;
  const lam = lon * RAD;
  const c = Math.cos(phi);
  return [c * Math.cos(lam), c * Math.sin(lam), Math.sin(phi)];
}

export function fromUnitVec([x, y, z]: Vec3): LonLat {
  const lat = Math.asin(Math.max(-1, Math.min(1, z))) * DEG;
  const lon = Math.atan2(y, x) * DEG;
  return [lon, lat];
}

export function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function norm(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}

function normalize(a: Vec3): Vec3 {
  const l = norm(a);
  return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 1];
}

/** Exact latitude where the great-circle segment p0→p1 crosses the ±180° antimeridian (y = 0, x <= 0). */
function antimeridianLat(p0: Vec3, p1: Vec3): number {
  const n = cross(p0, p1);
  // Plane n·q = 0 with y = 0 => n[0]*x + n[2]*z = 0 => q ∝ (-n[2], 0, n[0])
  let qx = -n[2];
  let qz = n[0];
  if (qx > 0) {
    qx = -qx;
    qz = -qz;
  }
  const l = Math.hypot(qx, qz);
  if (l < 1e-15) return 0;
  return Math.asin(Math.max(-1, Math.min(1, qz / l))) * DEG;
}

/**
 * Great-circle arc from `a` to `b` via unit-vector slerp.
 * Splits across the ±180° antimeridian into a RFC 7946 §3.1.9 MultiLineString.
 */
export function greatCircle(a: LonLat, b: LonLat, options?: GreatCircleOptions): ArcGeometry {
  const u = toUnitVec(a);
  const v = toUnitVec(b);
  const sinD = norm(cross(u, v));
  const cosD = Math.max(-1, Math.min(1, dot(u, v)));
  const d = Math.atan2(sinD, cosD);

  if (d < 1e-12) {
    return {
      type: 'LineString',
      coordinates: [
        [a[0], a[1]],
        [b[0], b[1]],
      ],
    };
  }

  const distKm = d * EARTH_RADIUS_KM;
  const steps = greatCircleSteps(distKm, options);

  // Orthonormal basis (u, w) of the great-circle plane: p(angle) = cos(angle) u + sin(angle) w.
  let w: Vec3;
  if (sinD < 1e-9 && cosD < 0) {
    // Quasi-antipodes: route through the north pole.
    const pu = u[2];
    const ortho: Vec3 = [-pu * u[0], -pu * u[1], 1 - pu * u[2]];
    w = norm(ortho) > 1e-9 ? normalize(ortho) : ([1, 0, 0] as Vec3);
  } else {
    w = normalize([v[0] - cosD * u[0], v[1] - cosD * u[1], v[2] - cosD * u[2]]);
  }

  // One pass, one sin/cos pair: the angle is advanced by a rotation recurrence (drift ~3e-14 over 255 steps).
  const stepAngle = d / steps;
  const cs = Math.cos(stepAngle);
  const sn = Math.sin(stepAngle);
  let c = 1;
  let s = 0;
  let prevX = u[0];
  let prevY = u[1];
  let prevZ = u[2];
  let prevLon = a[0];
  const segments: LonLat[][] = [[[a[0], a[1]]]];
  for (let i = 1; i <= steps; i++) {
    const nc = c * cs - s * sn;
    s = s * cs + c * sn;
    c = nc;
    const x = c * u[0] + s * w[0];
    const y = c * u[1] + s * w[1];
    const z = c * u[2] + s * w[2];
    const last = i === steps;
    const lon = last ? b[0] : Math.atan2(y, x) * DEG;
    const lat = last ? b[1] : Math.asin(Math.max(-1, Math.min(1, z))) * DEG;
    const dLon = lon - prevLon;
    if (Math.abs(dLon) > 180) {
      const cutLat = antimeridianLat([prevX, prevY, prevZ], [x, y, z]);
      const exitLon = dLon < -180 ? 180 : -180;
      (segments[segments.length - 1] as LonLat[]).push([exitLon, cutLat]);
      segments.push([
        [-exitLon, cutLat],
        [lon, lat],
      ]);
    } else {
      (segments[segments.length - 1] as LonLat[]).push([lon, lat]);
    }
    prevX = x;
    prevY = y;
    prevZ = z;
    prevLon = lon;
  }

  const [only] = segments;
  return only && segments.length === 1
    ? { type: 'LineString', coordinates: only }
    : { type: 'MultiLineString', coordinates: segments };
}
