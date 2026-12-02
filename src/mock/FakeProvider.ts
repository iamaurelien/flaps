import type { FlightProvider } from '../server/providers/types.ts';
import type { FlightRecord } from '../shared/types.ts';

const DEFAULT_BASE_TIME = '2026-06-15T12:00:00.000Z';

function resolveClock(nowOpt?: () => Date): () => Date {
  if (nowOpt) return nowOpt;
  const envNow = process.env.FLAPS_NOW?.trim();
  if (envNow) {
    const parsed = new Date(envNow);
    if (!Number.isNaN(parsed.getTime())) return () => new Date(parsed.getTime());
  }
  return () => new Date(DEFAULT_BASE_TIME);
}

function addMinutes(base: Date, minutes: number): string {
  return new Date(base.getTime() + minutes * 60_000).toISOString();
}

export class FakeProvider implements FlightProvider {
  readonly name = 'fake' as const;
  readonly #now: () => Date;

  constructor(options: { now?: () => Date } = {}) {
    this.#now = resolveClock(options.now);
  }

  #buildFixtures(now: Date): FlightRecord[] {
    return [
      {
        id: 'fake-af1234',
        flightNumber: 'AF1234',
        airline: 'Air France',
        origin: 'CDG',
        destination: 'JFK',
        scheduledDeparture: addMinutes(now, -180),
        scheduledArrival: addMinutes(now, 300),
        actualDeparture: addMinutes(now, -155),
        delayMinutes: 25,
        status: 'active',
        position: { lat: 49.42, lon: -32.15, altitudeFt: 36000, groundSpeedKt: 485, headingDeg: 282 },
      },
      {
        id: 'fake-lh400',
        flightNumber: 'LH400',
        airline: 'Lufthansa',
        origin: 'FRA',
        destination: 'JFK',
        scheduledDeparture: addMinutes(now, 120),
        scheduledArrival: addMinutes(now, 630),
        delayMinutes: 0,
        status: 'scheduled',
      },
      {
        id: 'fake-ba303',
        flightNumber: 'BA303',
        airline: 'British Airways',
        origin: 'CDG',
        destination: 'LHR',
        scheduledDeparture: addMinutes(now, -150),
        scheduledArrival: addMinutes(now, -75),
        actualDeparture: addMinutes(now, -150),
        actualArrival: addMinutes(now, -72),
        delayMinutes: 3,
        status: 'landed',
      },
    ];
  }

  async getFlights(now?: Date): Promise<readonly FlightRecord[]> {
    return this.#buildFixtures(now ?? this.#now());
  }

  async getFlightByNumber(flightNumber: string, now?: Date): Promise<FlightRecord | null> {
    const target = flightNumber.trim().toUpperCase();
    const flights = await this.getFlights(now);
    return flights.find((f) => f.flightNumber === target) ?? null;
  }
}
