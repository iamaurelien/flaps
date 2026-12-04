import type { FlightPosition, FlightRecord, ProviderName } from '../../shared/types.ts';

/** What the tracker knows about a flight: enough to find the aircraft in a feed and to sanity-check it. */
export interface TrackQuery {
  flightNumber: string;
  /** ICAO callsign searched in the feed (e.g. AFR1234). */
  callsign: string;
  origin: { lat: number; lon: number };
  destination: { lat: number; lon: number };
  schedDep: number;
  schedArr: number;
}

export interface Observation {
  /** UTC ms at which the aircraft was at `position`. */
  observedAt: number;
  onGround: boolean;
  position: FlightPosition;
}

export class ProviderQuotaError extends Error {
  override name = 'ProviderQuotaError';
}

export interface FlightProvider {
  readonly name: ProviderName;
  getFlights(now?: Date): Promise<readonly FlightRecord[]>;
  getFlightByNumber(flightNumber: string, now?: Date): Promise<FlightRecord | null>;
  /**
   * Live observation of one flight. `null`: the aircraft is not in the feed (not an error).
   * Throws on timeout, HTTP error, unreadable payload, or `ProviderQuotaError` when the daily quota is spent.
   */
  observe(query: TrackQuery, now: Date): Promise<Observation | null>;
}
