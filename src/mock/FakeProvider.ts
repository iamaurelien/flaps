import type { FlightProvider } from '../server/providers/types.ts';
import type { FlightPosition, FlightRecord, FlightStatus } from '../shared/types.ts';

const DEFAULT_BASE_TIME = '2026-06-15T12:00:00.000Z';

interface Fixture {
  number: string;
  airline: string;
  origin: string;
  destination: string;
  /** Scheduled departure, in minutes from the clock. */
  depOffset: number;
  /** Scheduled duration, in minutes. */
  duration: number;
  status: FlightStatus;
  /** Departure delay; also the arrival delay unless `arrDelay` is given. */
  delay?: number;
  arrDelay?: number;
  divertedTo?: string;
  position?: FlightPosition;
}

// Local times below are checked by test/flights.test.ts (e.g. AF1234 leaves CDG 11:00 and lands JFK 13:00).
const FIXTURES: readonly Fixture[] = [
  {
    number: 'AF1234',
    airline: 'Air France',
    origin: 'CDG',
    destination: 'JFK',
    depOffset: -180,
    duration: 480,
    status: 'active',
    delay: 25,
    position: { lat: 49.42, lon: -32.15, altitudeFt: 36000, groundSpeedKt: 485, headingDeg: 282 },
  },
  {
    number: 'LH400',
    airline: 'Lufthansa',
    origin: 'FRA',
    destination: 'JFK',
    depOffset: 120,
    duration: 510,
    status: 'scheduled',
  },
  {
    number: 'BA303',
    airline: 'British Airways',
    origin: 'CDG',
    destination: 'LHR',
    depOffset: -150,
    duration: 75,
    status: 'landed',
    delay: 3,
  },
  {
    number: 'UA57',
    airline: 'United Airlines',
    origin: 'EWR',
    destination: 'CDG',
    depOffset: 600,
    duration: 455,
    status: 'scheduled',
  },
  {
    number: 'AF1680',
    airline: 'Air France',
    origin: 'CDG',
    destination: 'LIS',
    depOffset: 1440,
    duration: 155,
    status: 'scheduled',
  },
  {
    number: 'AF6204',
    airline: 'Air France',
    origin: 'ORY',
    destination: 'NCE',
    depOffset: 1440,
    duration: 85,
    status: 'cancelled',
  },
  {
    number: 'NZ10',
    airline: 'Air New Zealand',
    origin: 'AKL',
    destination: 'HNL',
    depOffset: 2910,
    duration: 520,
    status: 'scheduled',
  },
  {
    number: 'LX38',
    airline: 'SWISS',
    origin: 'ZRH',
    destination: 'SFO',
    depOffset: 10080,
    duration: 740,
    status: 'scheduled',
  },
  {
    number: 'AA1',
    airline: 'American Airlines',
    origin: 'JFK',
    destination: 'LAX',
    depOffset: -1440,
    duration: 385,
    status: 'landed',
    delay: 40,
    arrDelay: 38,
  },
  {
    number: 'IB6251',
    airline: 'Iberia',
    origin: 'MAD',
    destination: 'JFK',
    depOffset: -2880,
    duration: 505,
    status: 'diverted',
    arrDelay: -15,
    divertedTo: 'BOS',
  },
  {
    number: 'SQ322',
    airline: 'Singapore Airlines',
    origin: 'SIN',
    destination: 'LHR',
    depOffset: -4125,
    duration: 840,
    status: 'landed',
  },
  {
    number: 'QF9',
    airline: 'Qantas',
    origin: 'PER',
    destination: 'LHR',
    depOffset: -7300,
    duration: 1040,
    status: 'landed',
  },
];

function resolveClock(nowOpt?: () => Date): () => Date {
  if (nowOpt) return nowOpt;
  const envNow = process.env.FLAPS_NOW?.trim();
  if (envNow) {
    const parsed = new Date(envNow);
    if (!Number.isNaN(parsed.getTime())) return () => new Date(parsed.getTime());
  }
  return () => new Date(DEFAULT_BASE_TIME);
}

const iso = (ms: number): string => new Date(ms).toISOString();

export class FakeProvider implements FlightProvider {
  readonly name = 'fake' as const;
  readonly #now: () => Date;

  constructor(options: { now?: () => Date } = {}) {
    this.#now = resolveClock(options.now);
  }

  #buildFixtures(now: Date): FlightRecord[] {
    return FIXTURES.map((f) => {
      const dep = now.getTime() + f.depOffset * 60_000;
      const arr = dep + f.duration * 60_000;
      const departed = f.status === 'active' || f.status === 'landed' || f.status === 'diverted';
      const arrived = f.status === 'landed' || f.status === 'diverted';
      return {
        id: `fake-${f.number.toLowerCase()}`,
        flightNumber: f.number,
        airline: f.airline,
        origin: f.origin,
        destination: f.destination,
        ...(f.divertedTo ? { divertedTo: f.divertedTo } : {}),
        scheduledDeparture: iso(dep),
        scheduledArrival: iso(arr),
        ...(departed ? { actualDeparture: iso(dep + (f.delay ?? 0) * 60_000) } : {}),
        ...(arrived ? { actualArrival: iso(arr + (f.arrDelay ?? f.delay ?? 0) * 60_000) } : {}),
        delayMinutes: f.delay ?? 0,
        status: f.status,
        ...(f.position ? { position: f.position } : {}),
      };
    });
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
