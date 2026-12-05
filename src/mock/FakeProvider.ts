import type { FlightProvider, Observation, TrackQuery } from '../server/providers/types.ts';
import { computeFlightProgress } from '../shared/flightProgress.ts';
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
  departureTerminal?: string;
  departureGate?: string;
  arrivalTerminal?: string;
  arrivalGate?: string;
  aircraftType?: string;
  registration?: string;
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
    departureTerminal: '2E',
    departureGate: 'K42',
    arrivalTerminal: '1',
    arrivalGate: 'B24',
    aircraftType: 'Airbus A350-900',
    registration: 'F-HTYA',
  },
  {
    number: 'LH400',
    airline: 'Lufthansa',
    origin: 'FRA',
    destination: 'JFK',
    depOffset: 120,
    duration: 510,
    status: 'scheduled',
    departureTerminal: '1',
    departureGate: 'Z58',
    arrivalTerminal: '1',
    arrivalGate: '4',
    aircraftType: 'Boeing 747-8i',
    registration: 'D-ABYA',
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
    departureTerminal: '2A',
    departureGate: 'C35',
    arrivalTerminal: '5',
    arrivalGate: 'A10',
    aircraftType: 'Airbus A320neo',
    registration: 'G-TTNA',
  },
  {
    number: 'UA57',
    airline: 'United Airlines',
    origin: 'EWR',
    destination: 'CDG',
    depOffset: 600,
    duration: 455,
    status: 'scheduled',
    departureTerminal: 'C',
    departureGate: 'C124',
    arrivalTerminal: '1',
    aircraftType: 'Boeing 787-10',
    registration: 'N12003',
  },
  {
    number: 'AF1680',
    airline: 'Air France',
    origin: 'CDG',
    destination: 'LIS',
    depOffset: 1440,
    duration: 155,
    status: 'scheduled',
    departureTerminal: '2F',
    aircraftType: 'Airbus A220-300',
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
    departureTerminal: '3',
    arrivalTerminal: '2',
    aircraftType: 'Airbus A380-800',
    registration: '9V-SKW',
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
        ...(f.departureTerminal ? { departureTerminal: f.departureTerminal } : {}),
        ...(f.departureGate ? { departureGate: f.departureGate } : {}),
        ...(f.arrivalTerminal ? { arrivalTerminal: f.arrivalTerminal } : {}),
        ...(f.arrivalGate ? { arrivalGate: f.arrivalGate } : {}),
        ...(f.aircraftType ? { aircraftType: f.aircraftType } : {}),
        ...(f.registration ? { registration: f.registration } : {}),
      };
    });
  }

  async getFlights(now?: Date): Promise<readonly FlightRecord[]> {
    return this.#buildFixtures(now ?? this.#now());
  }

  /**
   * Deterministic scenario for any flight: absent from the feed before departure, then flying the great
   * circle at constant speed, then on the ground at the destination. A fixture number keeps its fixture
   * delay (AF1234: +25 min), so the tracker walks scheduled → active → landed with that delay.
   */
  async observe(q: TrackQuery, now: Date = this.#now()): Promise<Observation | null> {
    const fixture = FIXTURES.find((f) => f.number === q.flightNumber);
    const dep = q.schedDep + (fixture?.delay ?? 0) * 60_000;
    const arr = q.schedArr + (fixture?.arrDelay ?? fixture?.delay ?? 0) * 60_000;
    const nowMs = now.getTime();
    if (nowMs < dep) return null;
    const p = computeFlightProgress(
      {
        scheduledDeparture: iso(dep),
        scheduledArrival: iso(arr),
        actualDeparture: null,
        actualArrival: null,
        delayMinutes: 0,
        status: 'active',
        origin: q.origin,
        destination: q.destination,
        divertedTo: null,
      },
      nowMs,
    );
    const onGround = p.phase === 'after';
    return {
      // A parked aircraft is reported as of its touch-down, like a feed that last saw it moving.
      observedAt: onGround ? arr : nowMs,
      onGround,
      position: {
        lat: p.position[1],
        lon: p.position[0],
        altitudeFt: onGround ? 0 : 36_000,
        groundSpeedKt: onGround ? 0 : Math.round(p.totalKm / ((arr - dep) / 3_600_000) / 1.852),
        headingDeg: p.headingDeg,
      },
    };
  }

  async getFlightByNumber(flightNumber: string, now?: Date): Promise<FlightRecord | null> {
    const target = flightNumber.trim().toUpperCase();
    const flights = await this.getFlights(now);
    return flights.find((f) => f.flightNumber === target) ?? null;
  }
}
