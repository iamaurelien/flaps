import type { AirportIndex } from '../server/airports.ts';
import type { FlightRepo } from '../server/flights/repo.ts';
import { localDate } from '../shared/time.ts';
import { FakeProvider } from './FakeProvider.ts';

function mustGet(airports: AirportIndex, iata: string) {
  const ref = airports.get(iata);
  if (!ref) throw new Error(`airports.json lacks the fake fixture airport ${iata}`);
  return ref;
}

/** Inserts the 12 deterministic flights (source='fake') when FLAPS_PROVIDER=fake and FLAPS_SEED_FAKE=1. Idempotent. */
export async function seedFakeFlights(repo: FlightRepo, airports: AirportIndex, now: Date): Promise<number> {
  const flights = await new FakeProvider({ now: () => now }).getFlights();
  let inserted = 0;
  for (const f of flights) {
    const origin = mustGet(airports, f.origin);
    const destination = mustGet(airports, f.destination);
    const schedDep = Date.parse(f.scheduledDeparture);
    const flight = repo.insert(
      {
        id: f.id,
        flightNumber: f.flightNumber,
        airlineIata: f.flightNumber.slice(0, 2),
        airlineName: f.airline,
        flightDate: localDate(schedDep, origin.tz),
        origin,
        destination,
        divertedTo: f.divertedTo ? mustGet(airports, f.divertedTo) : null,
        schedDep,
        schedArr: Date.parse(f.scheduledArrival),
        actualDep: f.actualDeparture ? Date.parse(f.actualDeparture) : null,
        actualArr: f.actualArrival ? Date.parse(f.actualArrival) : null,
        delayMin: f.delayMinutes,
        status: f.status,
        source: 'fake',
        tripId: null,
        arrivalDayOffset: undefined,
        departureTerminal: f.departureTerminal ?? null,
        departureGate: f.departureGate ?? null,
        arrivalTerminal: f.arrivalTerminal ?? null,
        arrivalGate: f.arrivalGate ?? null,
        aircraftType: f.aircraftType ?? null,
        registration: f.registration ?? null,
      },
      { ifAbsent: true },
    );
    if (flight) inserted += 1;
  }
  return inserted;
}
