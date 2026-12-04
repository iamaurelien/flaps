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
  source: 'fake' | 'adsbdb';
}

export interface Trip {
  id: string;
  name: string;
  createdAt: number;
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
