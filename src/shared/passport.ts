import type { AirportRef, Flight } from './flights.ts';
import { haversineKm } from './geo.ts';

export interface AirlineStat {
  iata: string;
  name: string | null;
  flights: number;
}

export interface PassportStats {
  /** Vols pris en compte (hors annulés) ; `cancelledCount` à part. */
  flightCount: number;
  cancelledCount: number;
  /** Somme des distances orthodromiques (km), arrondie au 0,1 km. */
  totalKm: number;
  /** Temps de vol total, départ→arrivée réels quand ils existent, prévus sinon. */
  flightMs: number;
  /** Codes pays distincts visités (origine et arrivée/déroutement), triés. */
  countries: string[];
  /** Compagnies distinctes (code IATA), triées par code. */
  airlines: AirlineStat[];
  /** Années de départ distinctes (AAAA), triées décroissantes. */
  years: number[];
}

/** Arrivée du trajet : réelle si connue, sinon prévue + retard constaté (comme `partitionFlights`). */
export function flightEndPoint(flight: Flight): AirportRef {
  return flight.divertedTo ?? flight.destination;
}

/** Durée du vol en ms : départ→arrivée réels quand ils existent, prévus sinon. */
export function flightDurationMs(flight: Flight): number {
  const dep = Date.parse(flight.actualDeparture ?? flight.scheduledDeparture);
  const arrScheduled = Date.parse(flight.scheduledArrival);
  const arr = flight.actualArrival ? Date.parse(flight.actualArrival) : arrScheduled + flight.delayMinutes * 60_000;
  return Math.max(0, arr - dep);
}

/** Distance orthodromique du trajet (origine → arrivée ou déroutement), en km. */
export function flightRouteKm(flight: Flight): number {
  const end = flightEndPoint(flight);
  return haversineKm(flight.origin.lat, flight.origin.lon, end.lat, end.lon);
}

/** Vols d'une année de départ (AAAA), hors annulés, triés par départ. */
export function flightsForYear(flights: readonly Flight[], year: number): Flight[] {
  const prefix = `${year}-`;
  return flights
    .filter((f) => f.flightDate.startsWith(prefix) && f.status !== 'cancelled')
    .sort((a, b) => Date.parse(a.scheduledDeparture) - Date.parse(b.scheduledDeparture) || a.id.localeCompare(b.id));
}

/**
 * Statistiques « passeport » d'un carnet de vol. Les vols annulés ne comptent ni en distance ni en
 * temps de vol, mais restent dans `cancelledCount` ; un déroutement compte vers l'aéroport de déroutement.
 */
export function computePassportStats(flights: readonly Flight[]): PassportStats {
  let totalKm = 0;
  let flightMs = 0;
  let cancelledCount = 0;
  let flightCount = 0;
  const countries = new Set<string>();
  const airlines = new Map<string, AirlineStat>();
  const years = new Set<number>();

  for (const flight of flights) {
    const year = Number(flight.flightDate.slice(0, 4));
    if (Number.isInteger(year)) years.add(year);
    if (flight.status === 'cancelled') {
      cancelledCount += 1;
      continue;
    }
    flightCount += 1;
    totalKm += flightRouteKm(flight);
    flightMs += flightDurationMs(flight);
    countries.add(flight.origin.country);
    countries.add(flightEndPoint(flight).country);
    const prev = airlines.get(flight.airline.iata);
    if (prev) {
      prev.flights += 1;
      if (!prev.name && flight.airline.name) prev.name = flight.airline.name;
    } else {
      airlines.set(flight.airline.iata, {
        iata: flight.airline.iata,
        name: flight.airline.name,
        flights: 1,
      });
    }
  }

  return {
    flightCount,
    cancelledCount,
    totalKm: Math.round(totalKm * 10) / 10,
    flightMs,
    countries: [...countries].sort(),
    airlines: [...airlines.values()].sort((a, b) => a.iata.localeCompare(b.iata)),
    years: [...years].sort((a, b) => b - a),
  };
}
