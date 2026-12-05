import { type Context, Hono } from 'hono';
import type { RouteLookup } from '../../shared/flights.ts';
import { partitionFlights, toDayOffset } from '../../shared/flights.ts';
import { inferArrival, zonedToUtc } from '../../shared/time.ts';
import { isFlightDate, isIata, isTime, isUuid, parseFlightNumber, parseOptionalMeta } from '../../shared/validate.ts';
import type { AirportIndex } from '../airports.ts';
import { type AppEnv, rateLimit } from '../http/middleware.ts';
import type { FlightLookup } from '../lookup/types.ts';
import { DuplicateFlightError, type FlightRepo } from './repo.ts';

export interface FlightRoutesDeps {
  repo: FlightRepo;
  airports: AirportIndex;
  lookup: FlightLookup;
  now: () => number;
  lookupRateLimitMax?: number;
}

type FieldErrors = Record<string, string>;

const invalidFields = (values: Record<string, unknown>): FieldErrors =>
  Object.fromEntries(
    Object.entries(values)
      .filter(([, v]) => v === null)
      .map(([k]) => [k, 'invalid']),
  );

const invalidInput = (c: Context<AppEnv>, fields: FieldErrors) => c.json({ error: 'invalid_input', fields }, 400);

async function readObject(c: Context<AppEnv>): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await c.req.json();
    return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const notFound = (c: Context<AppEnv>) => c.json({ error: 'not_found' }, 404);

export function flightRoutes(deps: FlightRoutesDeps): Hono<AppEnv> {
  const { repo, airports, lookup } = deps;
  const now = () => deps.now();
  const routes = new Hono<AppEnv>();

  routes.get('/flights', (c) => c.json(partitionFlights(repo.list(), now())));

  routes.get('/flights/:id', (c) => {
    const flight = isUuid(c.req.param('id')) ? repo.get(c.req.param('id')) : null;
    return flight ? c.json(flight) : notFound(c);
  });

  routes.delete('/flights/:id', (c) => {
    const deleted = isUuid(c.req.param('id')) && repo.delete(c.req.param('id'));
    return deleted ? c.body(null, 204) : notFound(c);
  });

  routes.post('/flights', async (c) => {
    const body = await readObject(c);
    if (!body) return invalidInput(c, { body: 'invalid' });
    const flightNumber = typeof body.flightNumber === 'string' ? parseFlightNumber(body.flightNumber) : null;
    const date = typeof body.date === 'string' && isFlightDate(body.date, now()) ? body.date : null;
    const departureTime =
      typeof body.departureTime === 'string' && isTime(body.departureTime) ? body.departureTime : null;
    const arrivalTime = typeof body.arrivalTime === 'string' && isTime(body.arrivalTime) ? body.arrivalTime : null;
    const originCode = typeof body.origin === 'string' && isIata(body.origin) ? body.origin : null;
    const destinationCode = typeof body.destination === 'string' && isIata(body.destination) ? body.destination : null;
    const arrivalDayOffset = body.arrivalDayOffset === undefined ? undefined : toDayOffset(body.arrivalDayOffset);
    const tripId = typeof body.tripId === 'string' && repo.tripExists(body.tripId) ? body.tripId : null;
    const departureTerminal = parseOptionalMeta(body.departureTerminal, 'terminal');
    const departureGate = parseOptionalMeta(body.departureGate, 'gate');
    const arrivalTerminal = parseOptionalMeta(body.arrivalTerminal, 'terminal');
    const arrivalGate = parseOptionalMeta(body.arrivalGate, 'gate');
    const aircraftType = parseOptionalMeta(body.aircraftType, 'aircraft');
    const registration = parseOptionalMeta(body.registration, 'registration');
    if (
      !flightNumber ||
      !date ||
      !departureTime ||
      !arrivalTime ||
      !originCode ||
      !destinationCode ||
      arrivalDayOffset === null ||
      (body.tripId !== undefined && tripId === null) ||
      !departureTerminal.ok ||
      !departureGate.ok ||
      !arrivalTerminal.ok ||
      !arrivalGate.ok ||
      !aircraftType.ok ||
      !registration.ok
    ) {
      return invalidInput(
        c,
        invalidFields({
          flightNumber,
          date,
          departureTime,
          arrivalTime,
          origin: originCode,
          destination: destinationCode,
          arrivalDayOffset,
          ...(body.tripId !== undefined ? { tripId } : {}),
          ...(departureTerminal.ok ? {} : { departureTerminal: null }),
          ...(departureGate.ok ? {} : { departureGate: null }),
          ...(arrivalTerminal.ok ? {} : { arrivalTerminal: null }),
          ...(arrivalGate.ok ? {} : { arrivalGate: null }),
          ...(aircraftType.ok ? {} : { aircraftType: null }),
          ...(registration.ok ? {} : { registration: null }),
        }),
      );
    }
    const origin = airports.get(originCode);
    const destination = airports.get(destinationCode);
    if (!origin || !destination) {
      return c.json({ error: 'unknown_airport', fields: invalidFields({ origin, destination }) }, 422);
    }
    if (origin.iata === destination.iata) return invalidInput(c, { destination: 'same_as_origin' });
    const departure = zonedToUtc(date, departureTime, origin.tz);
    if (!departure.ok) return c.json({ error: departure.error, fields: { departureTime: departure.error } }, 422);
    const arrival = inferArrival(departure.utcMs, date, arrivalTime, destination.tz, arrivalDayOffset);
    if (!arrival.ok) return c.json({ error: arrival.error, fields: { arrivalTime: arrival.error } }, 422);
    const cached = await lookup.cached(flightNumber);
    try {
      const flight = repo.insert({
        flightNumber,
        airlineIata: cached?.airline.iata || flightNumber.slice(0, 2),
        airlineName: cached?.airline.name ?? null,
        flightDate: date,
        origin,
        destination,
        divertedTo: null,
        schedDep: departure.utcMs,
        schedArr: arrival.utcMs,
        actualDep: null,
        actualArr: null,
        delayMin: 0,
        status: 'scheduled',
        source: 'manual',
        tripId,
        arrivalDayOffset,
        departureTerminal: departureTerminal.value,
        departureGate: departureGate.value,
        arrivalTerminal: arrivalTerminal.value,
        arrivalGate: arrivalGate.value,
        aircraftType: aircraftType.value ?? cached?.aircraftType ?? null,
        registration: registration.value ?? cached?.registration ?? null,
      });
      return c.json(flight, 201);
    } catch (err) {
      if (err instanceof DuplicateFlightError) return c.json({ error: 'duplicate' }, 409);
      throw err;
    }
  });

  routes.get('/airports', (c) => {
    const q = c.req.query('q') ?? '';
    if (q.trim().length < 2 || q.length > 40) return invalidInput(c, { q: 'invalid' });
    return c.json(airports.search(q));
  });

  routes.get('/airports/:iata', (c) => {
    const airport = airports.get(c.req.param('iata').toUpperCase());
    return airport ? c.json(airport) : notFound(c);
  });

  routes.use(
    '/lookup/flight',
    rateLimit({ name: 'lookup', windowMs: 5 * 60_000, max: deps.lookupRateLimitMax ?? 30, now: deps.now }),
  );

  routes.get('/lookup/flight', async (c) => {
    const raw = c.req.query('number') ?? '';
    const flightNumber = parseFlightNumber(raw);
    if (!flightNumber) return invalidInput(c, { number: 'invalid' });
    const result = await lookup.lookup(flightNumber);
    if (result.ok) return c.json(result.route satisfies RouteLookup);
    if (result.reason === 'not_found') return notFound(c);
    return c.json({ error: 'lookup_unavailable' }, 503);
  });

  routes.get('/trips', (c) => c.json(repo.listTrips()));

  routes.post('/trips', async (c) => {
    const body = await readObject(c);
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    if (name.length < 1 || name.length > 80) return invalidInput(c, { name: 'invalid' });
    return c.json(repo.createTrip(name), 201);
  });

  return routes;
}
