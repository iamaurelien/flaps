import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { seedFakeFlights } from '../src/mock/seed.ts';
import { loadAirports } from '../src/server/airports.ts';
import { openDatabase } from '../src/server/db/sqlite.ts';
import { FlightRepo } from '../src/server/flights/repo.ts';
import type { Logger } from '../src/server/logger.ts';
import { unavailableLookup } from '../src/server/lookup/types.ts';
import type { Flight, FlightList, RouteLookup } from '../src/shared/flights.ts';
import { haversineKm } from '../src/shared/geo.ts';
import { calendarDayOffset, localDate, localTime } from '../src/shared/time.ts';
import { buildTestEnv, createSessionCookie, del, get, NOW_MS, post } from './helpers.ts';

const AF1234 = {
  flightNumber: 'af 1234',
  date: '2026-06-15',
  departureTime: '11:00',
  arrivalTime: '13:00',
  origin: 'CDG',
  destination: 'JFK',
};

// number, origin, destination, status, dep date, dep time, arr date, arr time, delay, scheduled km (plan §8)
const PLAN = [
  ['AF1234', 'CDG', 'JFK', 'active', '2026-06-15', '11:00', '2026-06-15', '13:00', 25, 5834],
  ['LH400', 'FRA', 'JFK', 'scheduled', '2026-06-15', '16:00', '2026-06-15', '18:30', 0, 6189],
  ['BA303', 'CDG', 'LHR', 'landed', '2026-06-15', '11:30', '2026-06-15', '11:45', 3, 348],
  ['UA57', 'EWR', 'CDG', 'scheduled', '2026-06-15', '18:00', '2026-06-16', '07:35', 0, 5857],
  ['AF1680', 'CDG', 'LIS', 'scheduled', '2026-06-16', '14:00', '2026-06-16', '15:35', 0, 1470],
  ['AF6204', 'ORY', 'NCE', 'cancelled', '2026-06-16', '14:00', '2026-06-16', '15:25', 0, 676],
  ['NZ10', 'AKL', 'HNL', 'scheduled', '2026-06-18', '00:30', '2026-06-17', '11:10', 0, 7089],
  ['LX38', 'ZRH', 'SFO', 'scheduled', '2026-06-22', '14:00', '2026-06-22', '17:20', 0, 9376],
  ['AA1', 'JFK', 'LAX', 'landed', '2026-06-14', '08:00', '2026-06-14', '11:25', 40, 3974],
  ['IB6251', 'MAD', 'JFK', 'diverted', '2026-06-13', '14:00', '2026-06-13', '16:25', 0, 5760],
  ['SQ322', 'SIN', 'LHR', 'landed', '2026-06-12', '23:15', '2026-06-13', '06:15', 0, 10883],
  ['QF9', 'PER', 'LHR', 'landed', '2026-06-10', '18:20', '2026-06-11', '04:40', 0, 14508],
] as const;

const withinHalfPercent = (actual: number, expected: number) =>
  expect(Math.abs(actual - expected) / expected).toBeLessThan(0.005);

const json = async <T>(res: Response): Promise<T> => (await res.json()) as T;

async function seededEnv() {
  const env = buildTestEnv();
  const cookie = createSessionCookie(env.db, env.store);
  await seedFakeFlights(env.repo, env.airports, new Date(NOW_MS));
  return { ...env, cookie };
}

afterEach(() => vi.restoreAllMocks());

describe('authentication and request hardening', () => {
  it('returns 401 on every flight route without a session', async () => {
    const { app } = buildTestEnv();
    const id = randomUUID();
    const requests = [
      get('/api/flights'),
      get(`/api/flights/${id}`),
      del(`/api/flights/${id}`),
      post('/api/flights', AF1234),
      get('/api/airports?q=paris'),
      get('/api/airports/CDG'),
      get('/api/lookup/flight?number=AF1234'),
      get('/api/trips'),
      post('/api/trips', { name: 'Été' }),
    ];
    for (const req of requests) expect((await app.request(req)).status).toBe(401);
  });

  it('returns 403 without the expected Origin on POST and DELETE, 413 above 8 KiB', async () => {
    const { app, db, store } = buildTestEnv();
    const cookie = createSessionCookie(db, store);
    expect((await app.request(post('/api/flights', AF1234, cookie, null))).status).toBe(403);
    expect((await app.request(post('/api/flights', AF1234, cookie, 'https://evil.example'))).status).toBe(403);
    expect((await app.request(del(`/api/flights/${randomUUID()}`, cookie, null))).status).toBe(403);
    const big = post('/api/flights', { ...AF1234, flightNumber: 'x'.repeat(9000) }, cookie);
    const res = await app.request(big);
    expect(res.status).toBe(413);
    expect(await json(res)).toEqual({ error: 'payload_too_large' });
  });

  it('never touches the network with the fake provider and never logs flights or airports', async () => {
    const lines: string[] = [];
    const logger: Logger = {
      debug: () => {},
      info: (m, f) => lines.push(JSON.stringify({ m, ...f })),
      warn: (m, f) => lines.push(JSON.stringify({ m, ...f })),
      error: (m, f) => lines.push(JSON.stringify({ m, ...f })),
    };
    const { app, db, store } = buildTestEnv({ logger });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const cookie = createSessionCookie(db, store);
    await app.request(get('/api/lookup/flight?number=AF1234', cookie));
    await app.request(get('/api/airports?q=charles', cookie));
    await app.request(post('/api/flights', AF1234, cookie));
    expect(lines.join('\n')).toContain('/api/lookup/flight');
    expect(lines.join('\n')).not.toMatch(/AF1234|Charles|CDG/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('flights API on the fake provider', () => {
  it('looks up AF1234 → CDG/JFK (criterion J2)', async () => {
    const { app, db, store } = buildTestEnv();
    const cookie = createSessionCookie(db, store);
    const res = await app.request(get('/api/lookup/flight?number=af1234', cookie));
    expect(res.status).toBe(200);
    const route = await json<RouteLookup>(res);
    expect(route).toMatchObject({
      flightNumber: 'AF1234',
      airline: { iata: 'AF', name: 'Air France' },
      source: 'fake',
    });
    expect(route.origin).toMatchObject({ iata: 'CDG', tz: 'Europe/Paris' });
    expect(route.destination).toMatchObject({ iata: 'JFK', tz: 'America/New_York' });
    expect((await app.request(get('/api/lookup/flight?number=ZZ999', cookie))).status).toBe(404);
    expect((await app.request(get('/api/lookup/flight?number=12', cookie))).status).toBe(400);
  });

  it('adds AF1234 (201), persists it across a file reopen (criterion J2) and rejects duplicates (409)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'flaps-flights-'));
    try {
      const { app, db, store, now } = buildTestEnv({ dataDir: dir });
      const cookie = createSessionCookie(db, store);
      const res = await app.request(post('/api/flights', AF1234, cookie));
      expect(res.status).toBe(201);
      const flight = await json<Flight>(res);
      expect(flight).toMatchObject({
        flightNumber: 'AF1234',
        flightDate: '2026-06-15',
        scheduledDeparture: '2026-06-15T09:00:00.000Z',
        scheduledArrival: '2026-06-15T17:00:00.000Z',
        arrivalDayOffset: 0,
        status: 'scheduled',
        source: 'manual',
        airline: { iata: 'AF', name: 'Air France' },
        divertedTo: null,
      });
      withinHalfPercent(flight.distanceKm, 5834);
      expect((await app.request(post('/api/flights', AF1234, cookie))).status).toBe(409);
      expect(await json(await app.request(post('/api/flights', AF1234, cookie)))).toEqual({ error: 'duplicate' });
      db.close();

      const reopened = openDatabase(dir);
      const persisted = new FlightRepo(reopened, loadAirports(), now).get(flight.id);
      expect(persisted?.flightNumber).toBe('AF1234');
      expect(persisted?.origin.tz).toBe('Europe/Paris');
      reopened.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns 422 for unknown airports, DST gaps and impossible durations', async () => {
    const { app, db, store } = buildTestEnv();
    const cookie = createSessionCookie(db, store);
    const unknown = await app.request(post('/api/flights', { ...AF1234, destination: 'ZZZ' }, cookie));
    expect(unknown.status).toBe(422);
    expect(await json(unknown)).toEqual({ error: 'unknown_airport', fields: { destination: 'invalid' } });
    const gap = await app.request(
      post('/api/flights', { ...AF1234, date: '2026-03-29', departureTime: '02:30' }, cookie),
    );
    expect(await json(gap)).toEqual({
      error: 'nonexistent_local_time',
      fields: { departureTime: 'nonexistent_local_time' },
    });
    expect(gap.status).toBe(422);
    const short = await app.request(post('/api/flights', { ...AF1234, arrivalTime: '04:30' }, cookie));
    expect(await json(short)).toEqual({ error: 'invalid_duration', fields: { arrivalTime: 'invalid_duration' } });
  });

  it('returns 400 with per-field errors and never echoes the input', async () => {
    const { app, db, store } = buildTestEnv();
    const cookie = createSessionCookie(db, store);
    const res = await app.request(
      post(
        '/api/flights',
        {
          ...AF1234,
          flightNumber: '12AB',
          date: '2026-02-30',
          departureTime: '24:00',
          arrivalTime: 'x',
          origin: 'cdg',
          destination: 'CDG1',
          arrivalDayOffset: 5,
          tripId: 'missing',
        },
        cookie,
      ),
    );
    expect(res.status).toBe(400);
    expect(await json(res)).toEqual({
      error: 'invalid_input',
      fields: {
        flightNumber: 'invalid',
        date: 'invalid',
        departureTime: 'invalid',
        arrivalTime: 'invalid',
        origin: 'invalid',
        destination: 'invalid',
        arrivalDayOffset: 'invalid',
        tripId: 'invalid',
      },
    });
    const same = await app.request(post('/api/flights', { ...AF1234, destination: 'CDG' }, cookie));
    expect(await json(same)).toEqual({ error: 'invalid_input', fields: { destination: 'same_as_origin' } });
    expect((await app.request(post('/api/flights', 'not-json', cookie))).status).toBe(400);
  });

  it('handles a night flight with an explicit +1 day arrival and a trip', async () => {
    const { app, db, store } = buildTestEnv();
    const cookie = createSessionCookie(db, store);
    const trip = await json<{ id: string }>(await app.request(post('/api/trips', { name: '  Été 2026 ' }, cookie)));
    expect(await json(await app.request(get('/api/trips', cookie)))).toEqual([{ ...trip, name: 'Été 2026' }]);
    expect((await app.request(post('/api/trips', { name: '' }, cookie))).status).toBe(400);
    const input = {
      flightNumber: 'UA57',
      date: '2026-06-15',
      departureTime: '18:00',
      arrivalTime: '07:35',
      origin: 'EWR',
      destination: 'CDG',
      arrivalDayOffset: 1,
      tripId: trip.id,
    };
    const flight = await json<Flight>(await app.request(post('/api/flights', input, cookie)));
    expect(flight).toMatchObject({
      flightDate: '2026-06-15',
      scheduledDeparture: '2026-06-15T22:00:00.000Z',
      scheduledArrival: '2026-06-16T05:35:00.000Z',
      arrivalDayOffset: 1,
      tripId: trip.id,
    });
    expect(localDate(Date.parse(flight.scheduledArrival), 'Europe/Paris')).toBe('2026-06-16');
    expect(
      (await app.request(post('/api/flights', { ...input, flightNumber: 'UA58', arrivalDayOffset: 0 }, cookie))).status,
    ).toBe(422);
  });

  it('searches airports and resolves a single IATA', async () => {
    const { app, db, store } = buildTestEnv();
    const cookie = createSessionCookie(db, store);
    const results = await json<Array<{ iata: string }>>(
      await app.request(get('/api/airports?q=saint-exup%C3%A9ry', cookie)),
    );
    expect(results.map((a) => a.iata)).toContain('LYS');
    expect(results.length).toBeLessThanOrEqual(10);
    expect((await app.request(get('/api/airports?q=A', cookie))).status).toBe(400);
    expect((await app.request(get(`/api/airports?q=${'a'.repeat(41)}`, cookie))).status).toBe(400);
    expect(await json(await app.request(get('/api/airports/cdg', cookie)))).toMatchObject({
      iata: 'CDG',
      icao: 'LFPG',
    });
    expect((await app.request(get('/api/airports/ZZZ', cookie))).status).toBe(404);
  });

  it('lists, reads and deletes a flight', async () => {
    const { app, db, store } = buildTestEnv();
    const cookie = createSessionCookie(db, store);
    const created = await json<Flight>(
      await app.request(
        post(
          '/api/flights',
          {
            ...AF1234,
            flightNumber: 'BA303',
            date: '2026-06-20',
            origin: 'CDG',
            destination: 'LHR',
            departureTime: '11:30',
            arrivalTime: '11:45',
          },
          cookie,
        ),
      ),
    );
    const list = await json<FlightList>(await app.request(get('/api/flights', cookie)));
    expect(list.past).toEqual([]);
    expect(list.upcoming.map((f) => f.id)).toEqual([created.id]);
    expect((await app.request(get(`/api/flights/${created.id}`, cookie))).status).toBe(200);
    expect((await app.request(get('/api/flights/not-a-uuid', cookie))).status).toBe(404);
    expect((await app.request(get(`/api/flights/${randomUUID()}`, cookie))).status).toBe(404);
    expect((await app.request(del(`/api/flights/${created.id}`, cookie))).status).toBe(204);
    expect((await app.request(del(`/api/flights/${created.id}`, cookie))).status).toBe(404);
    expect((await json<FlightList>(await app.request(get('/api/flights', cookie)))).upcoming).toEqual([]);
  });

  it('answers 503 lookup_unavailable when no route lookup is wired (provider ≠ fake until J2b)', async () => {
    const { app, db, store } = buildTestEnv({ lookup: unavailableLookup });
    const cookie = createSessionCookie(db, store);
    expect(await json(await app.request(get('/api/lookup/flight?number=AF1234', cookie)))).toEqual({
      error: 'lookup_unavailable',
    });
  });

  it('rate-limits the lookup endpoint', async () => {
    const { app, db, store } = buildTestEnv({ lookupRateLimitMax: 2 });
    const cookie = createSessionCookie(db, store);
    expect((await app.request(get('/api/lookup/flight?number=AF1234', cookie))).status).toBe(200);
    expect((await app.request(get('/api/lookup/flight?number=LH400', cookie))).status).toBe(200);
    expect((await app.request(get('/api/lookup/flight?number=LH400', cookie))).status).toBe(429);
  });
});

describe('the 12 seeded flights', () => {
  it('match the plan: local times, statuses, delays, day offsets and distances (±0.5 %)', async () => {
    const { repo } = await seededEnv();
    const flights = new Map(repo.list().map((f) => [f.flightNumber, f]));
    expect(flights.size).toBe(12);
    let scheduledTotal = 0;
    for (const [number, o, d, status, depDate, depTime, arrDate, arrTime, delay, km] of PLAN) {
      const f = flights.get(number);
      if (!f) throw new Error(`missing ${number}`);
      const schedDep = Date.parse(f.scheduledDeparture);
      const schedArr = Date.parse(f.scheduledArrival);
      expect([f.origin.iata, f.destination.iata, f.status, f.delayMinutes]).toEqual([o, d, status, delay]);
      expect([f.flightDate, localDate(schedDep, f.origin.tz), localTime(schedDep, f.origin.tz)]).toEqual([
        depDate,
        depDate,
        depTime,
      ]);
      expect([localDate(schedArr, f.destination.tz), localTime(schedArr, f.destination.tz)]).toEqual([
        arrDate,
        arrTime,
      ]);
      const scheduled = haversineKm(f.origin.lat, f.origin.lon, f.destination.lat, f.destination.lon);
      scheduledTotal += scheduled;
      withinHalfPercent(scheduled, km);
      if (f.divertedTo) {
        expect([number, f.divertedTo.iata]).toEqual(['IB6251', 'BOS']);
        withinHalfPercent(f.distanceKm, 5473);
      } else withinHalfPercent(f.distanceKm, km);
      expect(f.arrivalDayOffset).toBe(calendarDayOffset(depDate, arrDate));
    }
    withinHalfPercent(scheduledTotal, 71_677);
    const af = flights.get('AF1234');
    expect(af?.actualDeparture).toBe('2026-06-15T09:25:00.000Z');
    const aa = flights.get('AA1');
    expect(Date.parse(aa?.actualArrival ?? '') - Date.parse(aa?.scheduledArrival ?? '')).toBe(38 * 60_000);
    expect(aa?.actualArrival).toBe('2026-06-14T19:03:00.000Z');
  });

  it('sort correctly at the default clock and 8 days later (criterion J2)', async () => {
    const { app, cookie, advance } = await seededEnv();
    const list = await json<FlightList>(await app.request(get('/api/flights', cookie)));
    expect(list.upcoming.map((f) => f.flightNumber)).toEqual([
      'AF1234',
      'LH400',
      'UA57',
      'AF1680',
      'AF6204',
      'NZ10',
      'LX38',
    ]);
    expect(list.past.map((f) => f.flightNumber)).toEqual(['BA303', 'AA1', 'IB6251', 'SQ322', 'QF9']);
    advance(8 * 86_400_000);
    const later = await json<FlightList>(await app.request(get('/api/flights', cookie)));
    expect(later.upcoming).toEqual([]);
    expect(later.past.map((f) => f.flightNumber)).toEqual([
      'LX38',
      'NZ10',
      'AF1680',
      'AF6204',
      'UA57',
      'LH400',
      'BA303',
      'AF1234',
      'AA1',
      'IB6251',
      'SQ322',
      'QF9',
    ]);
  });

  it('seed idempotently', async () => {
    const { repo, airports, db } = await seededEnv();
    expect(await seedFakeFlights(repo, airports, new Date(NOW_MS))).toBe(0);
    expect((db.prepare('SELECT COUNT(*) AS n FROM flights').get() as { n: number }).n).toBe(12);
  });

  it('persists optional gate, terminal and aircraft metadata and auto-fills aircraft from lookup cache', async () => {
    const { app, db, store } = buildTestEnv();
    const cookie = createSessionCookie(db, store);
    // Explicit metadata persisted & normalized
    const res = await app.request(
      post(
        '/api/flights',
        {
          ...AF1234,
          flightNumber: 'LH901',
          departureTerminal: ' 2e ',
          departureGate: ' k42 ',
          arrivalTerminal: '1',
          arrivalGate: 'b24',
          aircraftType: 'Airbus A350-900',
          registration: 'f-htya',
        },
        cookie,
      ),
    );
    expect(res.status).toBe(201);
    const created = await json<Flight>(res);
    expect(created).toMatchObject({
      departureTerminal: '2E',
      departureGate: 'K42',
      arrivalTerminal: '1',
      arrivalGate: 'B24',
      aircraftType: 'Airbus A350-900',
      registration: 'F-HTYA',
    });

    // Lookup auto-fills aircraftType & registration when omitted on POST /api/flights
    const autoRes = await app.request(post('/api/flights', AF1234, cookie));
    expect(autoRes.status).toBe(201);
    const autoFlight = await json<Flight>(autoRes);
    expect(autoFlight.aircraftType).toBe('Airbus A350-900');
    expect(autoFlight.registration).toBe('F-HTYA');
    expect(autoFlight.departureGate).toBeNull();

    // Invalid metadata rejected with 400
    const badRes = await app.request(
      post('/api/flights', { ...AF1234, flightNumber: 'BA902', departureGate: 'G'.repeat(17) }, cookie),
    );
    expect(badRes.status).toBe(400);
    expect(await json(badRes)).toEqual({ error: 'invalid_input', fields: { departureGate: 'invalid' } });
  });
});
