import type { Flight, FlightList } from './flights.ts';
import { flightDurationMs, flightEndPoint, flightRouteKm, isFlown, isLocatable } from './passport.ts';

/** Equatorial circumference of the Earth in kilometres (WGS-84). */
export const EARTH_CIRCUMFERENCE_KM = 40_075;

export interface FlightRecordEntry {
  id: string;
  flightNumber: string;
  originIata: string;
  destinationIata: string;
  originCity: string;
  destinationCity: string;
  distanceKm: number;
  durationMs: number;
  flightDate: string;
}

export interface TopAirportRecord {
  iata: string;
  city: string;
  country: string;
  visits: number;
}

export interface TopAirlineRecord {
  iata: string;
  name: string | null;
  flights: number;
}

export interface FlightRecords {
  flightCount: number;
  /** Number of Earth circumferences covered by flown distance. */
  earthLaps: number;
  airportCount: number;
  longestFlight: FlightRecordEntry | null;
  shortestFlight: FlightRecordEntry | null;
  topAirport: TopAirportRecord | null;
  topAirline: TopAirlineRecord | null;
}

/** Earth circumference multiple for a distance in km (always >= 0). */
export function earthLapsFromKm(totalKm: number): number {
  if (!Number.isFinite(totalKm) || totalKm <= 0) return 0;
  return totalKm / EARTH_CIRCUMFERENCE_KM;
}

function toRecordEntry(flight: Flight, distanceKm: number): FlightRecordEntry {
  const end = flightEndPoint(flight);
  return {
    id: flight.id,
    flightNumber: flight.flightNumber,
    originIata: flight.origin.iata,
    destinationIata: end.iata,
    originCity: flight.origin.city,
    destinationCity: end.city,
    distanceKm: Math.round(distanceKm * 10) / 10,
    durationMs: flightDurationMs(flight),
    flightDate: flight.flightDate,
  };
}

/**
 * Pure personal flight records computed from flown & locatable flights (matching `computePassportStats`).
 * Deterministic tie-breaking: most recent date then id for flights; alphabetical IATA for airports and airlines.
 */
export function computeFlightRecords(flights: readonly Flight[]): FlightRecords {
  let flightCount = 0;
  let totalKm = 0;
  let longest: { entry: FlightRecordEntry; km: number } | null = null;
  let shortest: { entry: FlightRecordEntry; km: number } | null = null;
  const airports = new Map<string, TopAirportRecord>();
  const airlines = new Map<string, TopAirlineRecord>();

  const bumpAirport = (iata: string, city: string, country: string) => {
    const prev = airports.get(iata);
    if (prev) {
      prev.visits += 1;
    } else {
      airports.set(iata, { iata, city, country, visits: 1 });
    }
  };

  for (const flight of flights) {
    if (!isFlown(flight.status)) continue;
    const end = flightEndPoint(flight);
    if (!isLocatable(flight.origin) || !isLocatable(end)) continue;

    flightCount += 1;
    const km = flightRouteKm(flight);
    totalKm += km;

    const entry = toRecordEntry(flight, km);
    if (
      !longest ||
      km > longest.km + 1e-6 ||
      (Math.abs(km - longest.km) <= 1e-6 &&
        (entry.flightDate > longest.entry.flightDate ||
          (entry.flightDate === longest.entry.flightDate && entry.id.localeCompare(longest.entry.id) < 0)))
    ) {
      longest = { entry, km };
    }
    if (
      !shortest ||
      km < shortest.km - 1e-6 ||
      (Math.abs(km - shortest.km) <= 1e-6 &&
        (entry.flightDate > shortest.entry.flightDate ||
          (entry.flightDate === shortest.entry.flightDate && entry.id.localeCompare(shortest.entry.id) < 0)))
    ) {
      shortest = { entry, km };
    }

    bumpAirport(flight.origin.iata, flight.origin.city, flight.origin.country);
    bumpAirport(end.iata, end.city, end.country);

    const prevAirline = airlines.get(flight.airline.iata);
    if (prevAirline) {
      prevAirline.flights += 1;
      if (!prevAirline.name && flight.airline.name) prevAirline.name = flight.airline.name;
    } else {
      airlines.set(flight.airline.iata, {
        iata: flight.airline.iata,
        name: flight.airline.name,
        flights: 1,
      });
    }
  }

  let topAirport: TopAirportRecord | null = null;
  for (const ap of airports.values()) {
    if (
      !topAirport ||
      ap.visits > topAirport.visits ||
      (ap.visits === topAirport.visits && ap.iata < topAirport.iata)
    ) {
      topAirport = ap;
    }
  }

  let topAirline: TopAirlineRecord | null = null;
  for (const al of airlines.values()) {
    if (
      !topAirline ||
      al.flights > topAirline.flights ||
      (al.flights === topAirline.flights && al.iata < topAirline.iata)
    ) {
      topAirline = al;
    }
  }

  return {
    flightCount,
    earthLaps: earthLapsFromKm(totalKm),
    airportCount: airports.size,
    longestFlight: longest?.entry ?? null,
    shortestFlight: shortest?.entry ?? null,
    topAirport,
    topAirline,
  };
}

/** Distinct flight years present in a `FlightList`, sorted descending. */
export function listFlightYears(list: FlightList | null): number[] {
  if (!list) return [];
  const years = new Set<number>();
  for (const flight of [...list.upcoming, ...list.past]) {
    const year = Number(flight.flightDate.slice(0, 4));
    if (Number.isInteger(year) && year > 1900) years.add(year);
  }
  return [...years].sort((a, b) => b - a);
}

/** Filters a `FlightList` to a single departure year (or returns it unchanged when `year === null`). */
export function filterFlightListByYear(list: FlightList, year: number | null): FlightList {
  if (year === null) return list;
  const prefix = `${year}-`;
  return {
    upcoming: list.upcoming.filter((f) => f.flightDate.startsWith(prefix)),
    past: list.past.filter((f) => f.flightDate.startsWith(prefix)),
  };
}
