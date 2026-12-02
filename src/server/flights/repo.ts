import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AirportRef, Flight, FlightStatus, Trip } from '../../shared/flights.ts';
import { haversineKm } from '../../shared/geo.ts';
import type { DayOffset } from '../../shared/time.ts';
import { calendarDayOffset, localDate } from '../../shared/time.ts';
import type { AirportIndex } from '../airports.ts';

export interface NewFlight {
  id?: string;
  flightNumber: string;
  airlineIata: string;
  airlineName: string | null;
  flightDate: string;
  origin: AirportRef;
  destination: AirportRef;
  divertedTo: AirportRef | null;
  schedDep: number;
  schedArr: number;
  actualDep: number | null;
  actualArr: number | null;
  delayMin: number;
  status: FlightStatus;
  source: Flight['source'];
  tripId: string | null;
  arrivalDayOffset: DayOffset | undefined;
}

type FlightRow = {
  id: string;
  trip_id: string | null;
  flight_number: string;
  airline_iata: string;
  airline_name: string | null;
  flight_date: string;
  origin: string;
  destination: string;
  diverted_to: string | null;
  origin_tz: string;
  destination_tz: string;
  sched_dep: number;
  sched_arr: number;
  actual_dep: number | null;
  actual_arr: number | null;
  delay_min: number;
  status: FlightStatus;
  source: Flight['source'];
};

export class DuplicateFlightError extends Error {
  override name = 'DuplicateFlightError';
}

const COLUMNS =
  'id, trip_id, flight_number, airline_iata, airline_name, flight_date, origin, destination, diverted_to, origin_tz, destination_tz, sched_dep, sched_arr, actual_dep, actual_arr, delay_min, status, source, created_at, updated_at';
const SELECT = `SELECT ${COLUMNS} FROM flights`;
const iso = (ms: number): string => new Date(ms).toISOString();

export class FlightRepo {
  readonly #db: DatabaseSync;
  readonly #airports: AirportIndex;
  readonly #now: () => number;

  constructor(db: DatabaseSync, airports: AirportIndex, now: () => number) {
    this.#db = db;
    this.#airports = airports;
    this.#now = now;
  }

  #ref(iata: string, fallbackTz: string): AirportRef {
    return (
      this.#airports.get(iata) ?? { iata, icao: '', name: iata, city: '', country: '', lat: 0, lon: 0, tz: fallbackTz }
    );
  }

  #toFlight(row: FlightRow): Flight {
    const origin = this.#ref(row.origin, row.origin_tz);
    const destination = this.#ref(row.destination, row.destination_tz);
    const divertedTo = row.diverted_to ? this.#ref(row.diverted_to, row.destination_tz) : null;
    const travelled = divertedTo ?? destination;
    return {
      id: row.id,
      tripId: row.trip_id,
      flightNumber: row.flight_number,
      airline: { iata: row.airline_iata, name: row.airline_name },
      flightDate: row.flight_date,
      origin,
      destination,
      divertedTo,
      scheduledDeparture: iso(row.sched_dep),
      scheduledArrival: iso(row.sched_arr),
      actualDeparture: row.actual_dep === null ? null : iso(row.actual_dep),
      actualArrival: row.actual_arr === null ? null : iso(row.actual_arr),
      delayMinutes: row.delay_min,
      status: row.status,
      source: row.source,
      distanceKm: Math.round(haversineKm(origin.lat, origin.lon, travelled.lat, travelled.lon) * 10) / 10,
      arrivalDayOffset: calendarDayOffset(row.flight_date, localDate(row.sched_arr, destination.tz)) as DayOffset,
    };
  }

  list(): Flight[] {
    return (this.#db.prepare(`${SELECT} ORDER BY sched_dep`).all() as FlightRow[]).map((r) => this.#toFlight(r));
  }

  get(id: string): Flight | null {
    const row = this.#db.prepare(`${SELECT} WHERE id = ?`).get(id) as FlightRow | undefined;
    return row ? this.#toFlight(row) : null;
  }

  /** Returns null when `ifAbsent` and the (number, date, origin) identity already exists. */
  insert(f: NewFlight, options: { ifAbsent?: boolean } = {}): Flight | null {
    const id = f.id ?? randomUUID();
    const now = this.#now();
    const verb = options.ifAbsent ? 'INSERT OR IGNORE' : 'INSERT';
    try {
      const res = this.#db
        .prepare(
          `${verb} INTO flights (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          f.tripId,
          f.flightNumber,
          f.airlineIata,
          f.airlineName,
          f.flightDate,
          f.origin.iata,
          f.destination.iata,
          f.divertedTo?.iata ?? null,
          f.origin.tz,
          f.destination.tz,
          f.schedDep,
          f.schedArr,
          f.actualDep,
          f.actualArr,
          f.delayMin,
          f.status,
          f.source,
          now,
          now,
        );
      if (res.changes !== 1) return null;
    } catch (err) {
      if (err instanceof Error && err.message.includes('UNIQUE constraint failed: flights.flight_number')) {
        throw new DuplicateFlightError(f.flightNumber);
      }
      throw err;
    }
    const flight = this.get(id);
    if (!flight) throw new Error('flight vanished after insert');
    return flight;
  }

  delete(id: string): boolean {
    return this.#db.prepare('DELETE FROM flights WHERE id = ?').run(id).changes === 1;
  }

  listTrips(): Trip[] {
    const rows = this.#db.prepare('SELECT id, name, created_at FROM trips ORDER BY created_at, id').all() as Array<{
      id: string;
      name: string;
      created_at: number;
    }>;
    return rows.map((r) => ({ id: r.id, name: r.name, createdAt: r.created_at }));
  }

  tripExists(id: string): boolean {
    return this.#db.prepare('SELECT 1 FROM trips WHERE id = ?').get(id) !== undefined;
  }

  createTrip(name: string): Trip {
    const createdAt = this.#now();
    const id = randomUUID();
    this.#db.prepare('INSERT INTO trips (id, name, created_at) VALUES (?, ?, ?)').run(id, name, createdAt);
    return { id, name, createdAt };
  }
}
