import type { AirportRef, Flight, FlightStatus } from './flights.ts';
import { haversineKm } from './geo.ts';

export interface AirlineStat {
  iata: string;
  name: string | null;
  flights: number;
}

export interface PassportStats {
  /** Vols réellement effectués (landed/diverted) et localisés, seuls pris en compte dans les totaux. */
  flightCount: number;
  /** Vol en cours, signalé à part, jamais dans les totaux. */
  activeCount: number;
  cancelledCount: number;
  /** Vols effectués mais dont un aéroport est inconnu de l'index (pas de coordonnées/pays) : exclus des totaux. */
  unlocalizedCount: number;
  /** Somme des distances orthodromiques (km), arrondie au 0,1 km. */
  totalKm: number;
  /** Temps de vol total, départ→arrivée réels quand ils existent, prévus sinon. */
  flightMs: number;
  /** Codes pays distincts visités (origine et arrivée/déroutement), triés. */
  countries: string[];
  /** Compagnies distinctes (code IATA), triées par code. */
  airlines: AirlineStat[];
  /**
   * Années à proposer dans le navigateur d'années, triées décroissantes : toute année qui compte au moins un vol
   * effectué, en cours ou annulé (pour que les notes « non compté » restent lisibles). Un vol seulement programmé
   * n'ouvre pas d'année. Les totaux, eux, ne changent pas.
   */
  years: number[];
  /** Années comptant au moins un vol effectué et localisé, triées décroissantes (année affichée par défaut). */
  flownYears: number[];
}

/** Un aéroport est localisable s'il a un pays et des coordonnées (le repli du repo met country:'', lat:0, lon:0). */
export function isLocatable(ref: AirportRef): boolean {
  return ref.country !== '' && Number.isFinite(ref.lat) && Number.isFinite(ref.lon) && (ref.lat !== 0 || ref.lon !== 0);
}

/** Le passeport compte ce qui a été volé : `landed` et `diverted` seulement. */
export function isFlown(status: FlightStatus): boolean {
  return status === 'landed' || status === 'diverted';
}

/** Aéroport d'arrivée du trajet : déroutement si présent. */
export function flightEndPoint(flight: Flight): AirportRef {
  return flight.divertedTo ?? flight.destination;
}

/** Départ en ms : réel si connu, sinon prévu. */
export function flightDepartureMs(flight: Flight): number {
  return Date.parse(flight.actualDeparture ?? flight.scheduledDeparture);
}

/** Arrivée en ms : réelle si connue, sinon prévue + retard constaté (comme `partitionFlights`). */
export function flightArrivalMs(flight: Flight): number {
  return flight.actualArrival
    ? Date.parse(flight.actualArrival)
    : Date.parse(flight.scheduledArrival) + flight.delayMinutes * 60_000;
}

/** Durée en ms : départ→arrivée réels si connus, sinon prévus (arrivée prévue + retard). */
export function flightDurationMs(flight: Flight): number {
  return Math.max(0, flightArrivalMs(flight) - flightDepartureMs(flight));
}

/** Distance orthodromique du trajet (origine → arrivée/déroutement), en km. */
export function flightRouteKm(flight: Flight): number {
  const end = flightEndPoint(flight);
  return haversineKm(flight.origin.lat, flight.origin.lon, end.lat, end.lon);
}

/** Vols d'une année de départ (AAAA) réellement effectués, triés par départ. */
export function flightsForYear(flights: readonly Flight[], year: number): Flight[] {
  const prefix = `${year}-`;
  return flights
    .filter((f) => isFlown(f.status) && f.flightDate.startsWith(prefix))
    .sort((a, b) => flightDepartureMs(a) - flightDepartureMs(b) || a.id.localeCompare(b.id));
}

/**
 * Stats « passeport » : seuls les vols effectués (`landed`/`diverted`) et localisés entrent dans les
 * totaux ; un vol en cours est compté à part (`activeCount`), un vol annulé dans `cancelledCount`,
 * et un vol dont un aéroport est inconnu de l'index dans `unlocalizedCount` (ni km, ni pays, ni arc).
 */
export function computePassportStats(flights: readonly Flight[]): PassportStats {
  let totalKm = 0;
  let flightMs = 0;
  let flightCount = 0;
  let activeCount = 0;
  let cancelledCount = 0;
  let unlocalizedCount = 0;
  const countries = new Set<string>();
  const airlines = new Map<string, AirlineStat>();
  const years = new Set<number>();
  const flownYears = new Set<number>();

  for (const flight of flights) {
    if (flight.status !== 'scheduled') years.add(Number(flight.flightDate.slice(0, 4)));
    if (flight.status === 'cancelled') {
      cancelledCount += 1;
      continue;
    }
    if (flight.status === 'active') {
      activeCount += 1;
      continue;
    }
    if (!isFlown(flight.status)) continue;
    const end = flightEndPoint(flight);
    if (!isLocatable(flight.origin) || !isLocatable(end)) {
      unlocalizedCount += 1;
      continue;
    }
    flightCount += 1;
    totalKm += flightRouteKm(flight);
    flightMs += flightDurationMs(flight);
    countries.add(flight.origin.country);
    countries.add(end.country);
    flownYears.add(Number(flight.flightDate.slice(0, 4)));
    const prev = airlines.get(flight.airline.iata);
    if (prev) {
      prev.flights += 1;
      if (!prev.name && flight.airline.name) prev.name = flight.airline.name;
    } else {
      airlines.set(flight.airline.iata, { iata: flight.airline.iata, name: flight.airline.name, flights: 1 });
    }
  }

  return {
    flightCount,
    activeCount,
    cancelledCount,
    unlocalizedCount,
    totalKm: Math.round(totalKm * 10) / 10,
    flightMs,
    countries: [...countries].sort(),
    airlines: [...airlines.values()].sort((a, b) => a.iata.localeCompare(b.iata)),
    years: [...years].sort((a, b) => b - a),
    flownYears: [...flownYears].sort((a, b) => b - a),
  };
}
