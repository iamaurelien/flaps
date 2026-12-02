import type { FlightRecord, ProviderName } from '../../shared/types.ts';

export interface FlightProvider {
  readonly name: ProviderName;
  getFlights(now?: Date): Promise<readonly FlightRecord[]>;
  getFlightByNumber(flightNumber: string, now?: Date): Promise<FlightRecord | null>;
}
