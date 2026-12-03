import { EARTH_RADIUS_KM } from './geo.ts';

export type LonLat = readonly [number, number];

export type ArcGeometry =
  | { type: 'LineString'; coordinates: LonLat[] }
  | { type: 'MultiLineString'; coordinates: LonLat[][] };

type Vec3 = readonly [number, number, number];

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;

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
export function greatCircle(a: LonLat, b: LonLat): ArcGeometry {
  const u = toUnitVec(a);
  const v = toUnitVec(b);
  const c = cross(u, v);
  const sinD = norm(c);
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
  const steps = Math.max(8, Math.min(128, Math.ceil(distKm / 100)));

  const vecs: Vec3[] = [];
  if (sinD < 1e-9 && cosD < 0) {
    // Quasi-antipodes: route through the north pole.
    const pole: Vec3 = [0, 0, 1];
    const pu = dot(pole, u);
    const ortho: Vec3 = [pole[0] - pu * u[0], pole[1] - pu * u[1], pole[2] - pu * u[2]];
    const w = norm(ortho) > 1e-9 ? normalize(ortho) : ([1, 0, 0] as Vec3);
    for (let i = 0; i <= steps; i++) {
      const ang = (i / steps) * d;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      vecs.push(normalize([ca * u[0] + sa * w[0], ca * u[1] + sa * w[1], ca * u[2] + sa * w[2]]));
    }
  } else {
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const s0 = Math.sin((1 - t) * d) / sinD;
      const s1 = Math.sin(t * d) / sinD;
      vecs.push([s0 * u[0] + s1 * v[0], s0 * u[1] + s1 * v[1], s0 * u[2] + s1 * v[2]]);
    }
  }

  const pts = vecs.map(fromUnitVec);
  pts[0] = [a[0], a[1]];
  pts[pts.length - 1] = [b[0], b[1]];

  const segments: LonLat[][] = [[pts[0]]];
  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1]!;
    const curr = pts[i]!;
    const dLon = curr[0] - prev[0];
    if (Math.abs(dLon) > 180) {
      const cutLat = antimeridianLat(vecs[i - 1]!, vecs[i]!);
      const exitLon = dLon < -180 ? 180 : -180;
      const enterLon = -exitLon;
      segments[segments.length - 1]!.push([exitLon, cutLat]);
      segments.push([[enterLon, cutLat], curr]);
    } else {
      segments[segments.length - 1]!.push(curr);
    }
  }

  return segments.length === 1
    ? { type: 'LineString', coordinates: segments[0]! }
    : { type: 'MultiLineString', coordinates: segments };
}
