import type { FlightStatus } from './flights.ts';
import { haversineKm } from './geo.ts';

const MINUTE_MS = 60_000;

/** Hard floor between two requests for the same airborne flight (AGENTS.md: in-flight interval >= 120 s). */
export const MIN_AIRBORNE_INTERVAL_MS = 120_000;
export const AIRBORNE_INTERVAL_MS = 240_000;
/** Before take-off (or while the aircraft is not seen) the only goal is to notice the departure. */
export const GROUND_INTERVAL_MS = 300_000;
export const BACKOFF_MAX_MS = 30 * MINUTE_MS;
export const WINDOW_BEFORE_MS = 60 * MINUTE_MS;
export const WINDOW_AFTER_MS = 120 * MINUTE_MS;
/** A live position older than this is not shown as live any more (the estimate takes over). */
export const LIVE_FRESH_MS = 10 * MINUTE_MS;

/** Cruise-only guard for the ETA: climb and descent speeds would give absurd delays. */
const ETA_MIN_SPEED_KT = 350;
const ETA_MIN_ALTITUDE_FT = 25_000;
const ETA_MIN_REMAINING_KM = 200;
const KNOT_KMH = 1.852;

export interface TrackedTimes {
  schedDep: number;
  schedArr: number;
  delayMin: number;
  status: FlightStatus;
}

/** Active tracking window (UTC ms): `null` for a flight that is cancelled, landed or diverted. */
export function trackingWindow(f: TrackedTimes): { start: number; end: number } | null {
  if (f.status !== 'scheduled' && f.status !== 'active') return null;
  return {
    start: f.schedDep - WINDOW_BEFORE_MS,
    end: f.schedArr + Math.max(0, f.delayMin) * MINUTE_MS + WINDOW_AFTER_MS,
  };
}

export type TrackingPhase = 'ground' | 'airborne';

/** Wait before the next request: the base interval doubled per consecutive failure, capped at 30 min. */
export function nextPollDelayMs(phase: TrackingPhase, failures: number): number {
  const base = phase === 'airborne' ? AIRBORNE_INTERVAL_MS : GROUND_INTERVAL_MS;
  return Math.min(BACKOFF_MAX_MS, base * 2 ** Math.max(0, failures));
}

/** First instant of the next UTC day, when the daily quota counter starts again. */
export function nextUtcMidnight(nowMs: number): number {
  return Math.floor(nowMs / 86_400_000 + 1) * 86_400_000;
}

export function isLiveFresh(observedAtMs: number, nowMs: number): boolean {
  return Number.isFinite(observedAtMs) && nowMs - observedAtMs >= 0 && nowMs - observedAtMs <= LIVE_FRESH_MS;
}

interface Point {
  lat: number;
  lon: number;
}

/** Rejects an aircraft reusing the callsign far from the route: the sum of both legs must stay near the direct distance. */
export function isPlausiblePosition(pos: Point, origin: Point, destination: Point): boolean {
  const direct = haversineKm(origin.lat, origin.lon, destination.lat, destination.lon);
  const via =
    haversineKm(origin.lat, origin.lon, pos.lat, pos.lon) +
    haversineKm(pos.lat, pos.lon, destination.lat, destination.lon);
  return via <= direct * 1.25 + 300;
}

export interface DelayInput {
  schedDep: number;
  schedArr: number;
  actualDep: number | null;
  nowMs: number;
  position: { lat: number; lon: number; altitudeFt: number; groundSpeedKt: number };
  destination: Point;
}

/**
 * Estimated arrival delay in minutes. In cruise: arrival time projected from the remaining great-circle
 * distance at the current ground speed. Otherwise the departure delay. The schedule is gate to gate while
 * the ETA is touch-down: the estimate is only good to about 15 minutes.
 */
export function estimateDelayMinutes(i: DelayInput): number {
  const { position: p } = i;
  const remainingKm = haversineKm(p.lat, p.lon, i.destination.lat, i.destination.lon);
  if (
    p.groundSpeedKt >= ETA_MIN_SPEED_KT &&
    p.altitudeFt >= ETA_MIN_ALTITUDE_FT &&
    remainingKm >= ETA_MIN_REMAINING_KM
  ) {
    const etaMs = i.nowMs + (remainingKm / (p.groundSpeedKt * KNOT_KMH)) * 3_600_000;
    return Math.round((etaMs - i.schedArr) / MINUTE_MS);
  }
  return i.actualDep === null ? 0 : Math.round((i.actualDep - i.schedDep) / MINUTE_MS);
}

/** The flights screen re-reads the list only while something can change: a flight in the air or about to leave. */
export function needsLiveRefresh(
  flights: ReadonlyArray<{ status: FlightStatus; scheduledDeparture: string }>,
  nowMs: number,
): boolean {
  return flights.some(
    (f) =>
      f.status === 'active' ||
      (f.status === 'scheduled' && Date.parse(f.scheduledDeparture) - nowMs <= WINDOW_BEFORE_MS),
  );
}
