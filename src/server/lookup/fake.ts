import type { FakeProvider } from '../../mock/FakeProvider.ts';
import type { RouteLookup } from '../../shared/flights.ts';
import type { AirportIndex } from '../airports.ts';
import type { FlightLookup, LookupResult } from './types.ts';

/** Zero network: resolves a flight number against the deterministic FakeProvider fixtures. */
export class FakeLookup implements FlightLookup {
  readonly #provider: FakeProvider;
  readonly #airports: AirportIndex;
  readonly #now: () => number;

  constructor(provider: FakeProvider, airports: AirportIndex, now: () => number) {
    this.#provider = provider;
    this.#airports = airports;
    this.#now = now;
  }

  async #resolve(number: string): Promise<RouteLookup | null> {
    const flight = await this.#provider.getFlightByNumber(number, new Date(this.#now()));
    if (!flight) return null;
    return {
      flightNumber: flight.flightNumber,
      airline: { iata: flight.flightNumber.slice(0, 2), name: flight.airline },
      origin: this.#airports.get(flight.origin),
      destination: this.#airports.get(flight.destination),
      ...(flight.aircraftType ? { aircraftType: flight.aircraftType } : {}),
      ...(flight.registration ? { registration: flight.registration } : {}),
      source: 'fake',
    };
  }

  async lookup(number: string): Promise<LookupResult> {
    const route = await this.#resolve(number);
    return route ? { ok: true, route } : { ok: false, reason: 'not_found' };
  }

  async cached(number: string): Promise<RouteLookup | null> {
    return this.#resolve(number);
  }
}
