import type { DayOffset } from './time.ts';
import type { FlightStatus, ProviderName } from './types.ts';

export type { DayOffset, FlightStatus };

export interface AirportRef {
  iata: string;
  icao: string;
  name: string;
  city: string;
  country: string;
  lat: number;
  lon: number;
  tz: string;
}

export interface AirlineRef {
  iata: string;
  name: string | null;
}

/** Last position reported by the active provider (ADS-B). Shown as live only while fresh (`isLiveFresh`). */
export interface LivePosition {
  lat: number;
  lon: number;
  altitudeFt: number;
  groundSpeedKt: number;
  headingDeg: number;
  /** ISO 8601 instant of the observation. */
  observedAt: string;
  /** Provider that reported it: `fake` is a simulation, not ADS-B. */
  source: ProviderName;
}

export interface Flight {
  id: string;
  tripId: string | null;
  flightNumber: string;
  airline: AirlineRef;
  flightDate: string;
  origin: AirportRef;
  destination: AirportRef;
  divertedTo: AirportRef | null;
  scheduledDeparture: string;
  scheduledArrival: string;
  actualDeparture: string | null;
  actualArrival: string | null;
  delayMinutes: number;
  status: FlightStatus;
  source: 'manual' | 'fake' | 'adsbdb';
  distanceKm: number;
  arrivalDayOffset: DayOffset;
  live: LivePosition | null;
  departureTerminal?: string | null;
  departureGate?: string | null;
  arrivalTerminal?: string | null;
  arrivalGate?: string | null;
  aircraftType?: string | null;
  registration?: string | null;
}

export interface FlightInput {
  flightNumber: string;
  date: string;
  departureTime: string;
  arrivalTime: string;
  origin: string;
  destination: string;
  arrivalDayOffset?: DayOffset;
  tripId?: string;
  departureTerminal?: string;
  departureGate?: string;
  arrivalTerminal?: string;
  arrivalGate?: string;
  aircraftType?: string;
  registration?: string;
}

export interface FlightList {
  upcoming: Flight[];
  past: Flight[];
}

/** Nombre total de vols du carnet (passés + en cours + à venir). */
export function totalFlights(list: FlightList): number {
  return list.upcoming.length + list.past.length;
}

export interface RouteLookup {
  flightNumber: string;
  airline: AirlineRef;
  origin: AirportRef | null;
  destination: AirportRef | null;
  /** ICAO callsign of the flight (e.g. AFR1234), used to find the aircraft in the ADS-B feed. */
  callsign?: string;
  aircraftType?: string | null;
  registration?: string | null;
  source: 'fake' | 'adsbdb';
}

export interface Trip {
  id: string;
  name: string;
  createdAt: number;
}

export type FlightCardState = 'upcoming' | 'active' | 'past';
export type FlightTimelineStage = 'departure' | 'takeoff' | 'inflight' | 'landing' | 'arrival';
export type FlightTimelineStatus = 'done' | 'current' | 'upcoming' | 'cancelled';

export interface FlightTimelineStep {
  stage: FlightTimelineStage;
  state: FlightTimelineStatus;
}

const DAY_OFFSETS: readonly number[] = [-1, 0, 1, 2];

export function toDayOffset(value: unknown): DayOffset | null {
  return typeof value === 'number' && DAY_OFFSETS.includes(value) ? (value as DayOffset) : null;
}

export function partitionFlights(flights: readonly Flight[], nowMs: number): FlightList {
  const upcoming: Flight[] = [];
  const past: Flight[] = [];
  for (const flight of flights) {
    const schedDep = Date.parse(flight.scheduledDeparture);
    const arrival = flight.actualArrival
      ? Date.parse(flight.actualArrival)
      : Date.parse(flight.scheduledArrival) + flight.delayMinutes * 60_000;
    const isPast =
      flight.status === 'landed' ||
      flight.status === 'diverted' ||
      (flight.status === 'cancelled' && schedDep <= nowMs) ||
      arrival <= nowMs;
    (isPast ? past : upcoming).push(flight);
  }
  const byNumber = (a: Flight, b: Flight) => a.flightNumber.localeCompare(b.flightNumber) || a.id.localeCompare(b.id);
  const byDep = (a: Flight, b: Flight) => Date.parse(a.scheduledDeparture) - Date.parse(b.scheduledDeparture);
  upcoming.sort((a, b) => byDep(a, b) || byNumber(a, b));
  past.sort((a, b) => byDep(b, a) || byNumber(a, b));
  return { upcoming, past };
}

const AIRLINE_CODE_RE = /^[A-Z0-9]{2,3}$/;
const FLIGHT_PREFIX_RE = /^([A-Z]{2,3}|[A-Z0-9]{2})\d/;

/** Extracts a 2-3 character IATA/ICAO airline monogram from an airline code or flight number. */
export function airlineMonogram(flightNumber: string, airlineIata?: string | null): string {
  const explicit = airlineIata?.trim().toUpperCase() ?? '';
  if (AIRLINE_CODE_RE.test(explicit) && /[A-Z]/.test(explicit)) return explicit;
  const cleaned = flightNumber.trim().toUpperCase().replace(/\s+/g, '');
  const match = FLIGHT_PREFIX_RE.exec(cleaned);
  if (match?.[1] && /[A-Z]/.test(match[1])) return match[1];
  const fallback = cleaned.replace(/[^A-Z0-9]/g, '').slice(0, 2);
  return fallback || '--';
}

export const AIRLINE_TONE_COUNT = 8;

/** Deterministic subtle accent palette index (0..7) for an airline monogram. */
export function airlineBadgeTone(code: string): number {
  const normalized = code.trim().toUpperCase();
  let hash = 5381;
  for (let i = 0; i < normalized.length; i += 1) {
    hash = (hash * 33 + normalized.charCodeAt(i)) >>> 0;
  }
  return hash % AIRLINE_TONE_COUNT;
}

/** Classifies a flight card into upcoming, active (in-flight), or past for visual hierarchy. */
export function flightCardState(
  flight: Pick<Flight, 'status' | 'scheduledDeparture'>,
  phase: 'before' | 'airborne' | 'after',
  nowMs: number,
): FlightCardState {
  if (flight.status === 'active') return 'active';
  if (flight.status === 'landed' || flight.status === 'diverted') return 'past';
  if (flight.status === 'cancelled') {
    const schedDep = Date.parse(flight.scheduledDeparture);
    return Number.isFinite(schedDep) && schedDep <= nowMs ? 'past' : 'upcoming';
  }
  if (phase === 'airborne') return 'active';
  if (phase === 'after') return 'past';
  return 'upcoming';
}

const TIMELINE_STAGES: readonly FlightTimelineStage[] = ['departure', 'takeoff', 'inflight', 'landing', 'arrival'];

/** Computes the 5-step FlightSheet progression timeline from status and estimated/live progress. */
export function computeFlightTimeline(
  flight: Pick<Flight, 'status'>,
  progress: { phase: 'before' | 'airborne' | 'after'; fraction: number },
): readonly FlightTimelineStep[] {
  if (flight.status === 'cancelled') {
    return TIMELINE_STAGES.map((stage, i) => ({ stage, state: i === 0 ? 'cancelled' : 'upcoming' }));
  }
  if (flight.status === 'landed' || flight.status === 'diverted' || progress.phase === 'after') {
    return TIMELINE_STAGES.map((stage) => ({ stage, state: 'done' }));
  }
  if (flight.status === 'active' || progress.phase === 'airborne') {
    const activeIndex = progress.fraction < 0.08 ? 1 : progress.fraction < 0.9 ? 2 : 3;
    return TIMELINE_STAGES.map((stage, i) => ({
      stage,
      state: i < activeIndex ? 'done' : i === activeIndex ? 'current' : 'upcoming',
    }));
  }
  return TIMELINE_STAGES.map((stage, i) => ({ stage, state: i === 0 ? 'current' : 'upcoming' }));
}
