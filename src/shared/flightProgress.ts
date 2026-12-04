import type { FlightStatus, LivePosition } from './flights.ts';
import { haversineKm } from './geo.ts';
import { cross, dot, fromUnitVec, type LonLat, norm, toUnitVec } from './geodesic.ts';
import type { Locale } from './i18n/index.ts';
import { isLiveFresh } from './tracking.ts';

interface Point {
  lat: number;
  lon: number;
}

/** The subset of `Flight` the progress estimate reads (kept structural so tests need no full fixtures). */
export interface ProgressFlight {
  scheduledDeparture: string;
  scheduledArrival: string;
  actualDeparture: string | null;
  actualArrival: string | null;
  delayMinutes: number;
  status: FlightStatus;
  origin: Point;
  destination: Point;
  divertedTo: Point | null;
  /** Last provider position, if any: used by `withLivePosition` only. */
  live?: LivePosition | null;
}

export type ProgressPhase = 'before' | 'airborne' | 'after';

export interface FlightProgress {
  phase: ProgressPhase;
  /** Share of the flight time elapsed, in [0, 1]. */
  fraction: number;
  departureMs: number;
  arrivalMs: number;
  /** Estimated position on the great circle at constant speed ([lon, lat]). */
  position: LonLat;
  /** Compass heading at `position`, degrees clockwise from north in [0, 360). */
  headingDeg: number;
  totalKm: number;
  flownKm: number;
  remainingKm: number;
}

type Vec3 = readonly [number, number, number];
const DEG = 180 / Math.PI;
const RAD = Math.PI / 180;
const MINUTE_MS = 60_000;

function scale(v: Vec3, k: number): Vec3 {
  return [v[0] * k, v[1] * k, v[2] * k];
}

function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

/** Point at `fraction` of the great circle from `a` to `b` (spherical linear interpolation). */
function slerp(a: Vec3, b: Vec3, fraction: number): Vec3 {
  const angle = Math.atan2(norm(cross(a, b)), dot(a, b));
  if (angle < 1e-12) return a;
  const sin = Math.sin(angle);
  return add(scale(a, Math.sin((1 - fraction) * angle) / sin), scale(b, Math.sin(fraction * angle) / sin));
}

/** Compass heading of the great circle a→b at point `p` (which lies on it). */
function headingAt(a: Vec3, b: Vec3, p: Vec3, fraction: number): number {
  // Tangent pointing towards b (first half) or away from a (second half): avoids the degenerate end points.
  const tangent = fraction < 0.5 ? sub(b, scale(p, dot(p, b))) : sub(scale(p, dot(p, a)), a);
  const len = norm(tangent);
  if (len < 1e-12) return 0;
  const [lon, lat] = fromUnitVec(p);
  const lam = lon * RAD;
  const phi = lat * RAD;
  const east: Vec3 = [-Math.sin(lam), Math.cos(lam), 0];
  const north: Vec3 = [-Math.sin(phi) * Math.cos(lam), -Math.sin(phi) * Math.sin(lam), Math.cos(phi)];
  const deg = Math.atan2(dot(tangent, east), dot(tangent, north)) * DEG;
  return (deg + 360) % 360;
}

/**
 * Estimated progress of a flight at `nowMs`, without any live position (constant speed on the great circle).
 * Departure and arrival are the actual times when known, otherwise the scheduled ones plus the delay.
 * A diverted flight is measured towards `divertedTo`; a cancelled flight never leaves the ground.
 */
export function computeFlightProgress(flight: ProgressFlight, nowMs: number): FlightProgress {
  const delayMs = flight.delayMinutes * MINUTE_MS;
  const departureMs = Date.parse(flight.actualDeparture ?? '') || Date.parse(flight.scheduledDeparture) + delayMs;
  const arrivalMs = Date.parse(flight.actualArrival ?? '') || Date.parse(flight.scheduledArrival) + delayMs;
  const end = flight.divertedTo ?? flight.destination;

  const a = toUnitVec([flight.origin.lon, flight.origin.lat]);
  const b = toUnitVec([end.lon, end.lat]);
  const totalKm = haversineKm(flight.origin.lat, flight.origin.lon, end.lat, end.lon);

  // Missing or unparseable times: nothing can be estimated, the flight stays on the ground at the origin.
  if (!Number.isFinite(departureMs) || !Number.isFinite(arrivalMs)) {
    return {
      phase: 'before',
      fraction: 0,
      departureMs,
      arrivalMs,
      position: fromUnitVec(a),
      headingDeg: headingAt(a, b, a, 0),
      totalKm,
      flownKm: 0,
      remainingKm: totalKm,
    };
  }

  const span = arrivalMs - departureMs;
  const raw = span > 0 ? (nowMs - departureMs) / span : nowMs >= arrivalMs ? 1 : 0;
  const fraction = flight.status === 'cancelled' ? 0 : Math.min(1, Math.max(0, raw));
  const phase: ProgressPhase =
    flight.status === 'cancelled' || nowMs < departureMs ? 'before' : nowMs >= arrivalMs ? 'after' : 'airborne';

  const p = slerp(a, b, fraction);

  return {
    phase,
    fraction,
    departureMs,
    arrivalMs,
    position: fromUnitVec(p),
    headingDeg: headingAt(a, b, p, fraction),
    totalKm,
    flownKm: totalKm * fraction,
    remainingKm: totalKm * (1 - fraction),
  };
}

export type LiveProgress = FlightProgress & { live: LivePosition | null };

/**
 * Replaces the estimated position by the provider's when the flight is active and the position is fresh
 * (`LIVE_FRESH_MS`); progress and remaining distance then follow the real position. Otherwise the estimate
 * is returned untouched with `live: null`.
 */
export function withLivePosition(flight: ProgressFlight, progress: FlightProgress, nowMs: number): LiveProgress {
  const live = flight.live ?? null;
  if (!live || flight.status !== 'active' || !isLiveFresh(Date.parse(live.observedAt), nowMs)) {
    return { ...progress, live: null };
  }
  const end = flight.divertedTo ?? flight.destination;
  const flownKm = haversineKm(flight.origin.lat, flight.origin.lon, live.lat, live.lon);
  const remainingKm = haversineKm(live.lat, live.lon, end.lat, end.lon);
  const sum = flownKm + remainingKm;
  return {
    ...progress,
    phase: 'airborne',
    fraction: sum > 0 ? flownKm / sum : 0,
    position: [live.lon, live.lat],
    headingDeg: live.headingDeg,
    flownKm,
    remainingKm,
    live,
  };
}

/** Whole-percent label shared by the sheet and the tests ("32 %"), localized narrow/regular no-break space. */
export function formatProgressPercent(fraction: number, locale: Locale = 'fr'): string {
  const sep = locale === 'es' ? '\u00A0' : '\u202F';
  return `${Math.round(fraction * 100)}${sep}%`;
}
