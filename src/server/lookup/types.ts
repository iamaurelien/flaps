import type { RouteLookup } from '../../shared/flights.ts';

export type LookupResult = { ok: true; route: RouteLookup } | { ok: false; reason: 'not_found' | 'unavailable' };

export interface FlightLookup {
  lookup(number: string): Promise<LookupResult>;
  /** Fresh cache entry only: never performs a network call. */
  cached(number: string): Promise<RouteLookup | null>;
}

/** Used until a network lookup is wired (J2b, adsbdb): every number answers 503 lookup_unavailable. */
export const unavailableLookup: FlightLookup = {
  lookup: async () => ({ ok: false, reason: 'unavailable' }),
  cached: async () => null,
};
