import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeProvider } from '../src/mock/FakeProvider.ts';
import { ConfigError, loadConfig } from '../src/server/config.ts';
import type { FlightRepo } from '../src/server/flights/repo.ts';
import { AdsbLolProvider } from '../src/server/providers/adsblol.ts';
import { ProviderQuotaError } from '../src/server/providers/types.ts';
import { createRuntime } from '../src/server/runtime.ts';
import { Tracker } from '../src/server/tracking/tracker.ts';
import type { Flight } from '../src/shared/flights.ts';
import { isLiveFresh } from '../src/shared/tracking.ts';
import { flightStatusDisplay } from '../src/web/format.ts';
import { buildTestEnv, createSessionCookie, type FetchTrap, get, NOW_MS, silentLogger, trapFetch } from './helpers.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const TICK = 30_000;
const PREFIX: Record<string, string> = { AF: 'AFR', LH: 'DLH', ZZ: 'ZZZ' };
const callsignOf = (n: string) => `${PREFIX[n.slice(0, 2)] ?? 'XXX'}${n.slice(2)}`;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

type Env = ReturnType<typeof buildTestEnv>;

function addFlight(
  env: Env,
  number: string,
  from: string,
  to: string,
  depMin: number,
  durMin: number,
  status: Flight['status'] = 'scheduled',
) {
  const origin = env.airports.get(from);
  const destination = env.airports.get(to);
  if (!origin || !destination) throw new Error('airport');
  const schedDep = NOW_MS + depMin * MIN;
  const flight = env.repo.insert({
    flightNumber: number,
    airlineIata: number.slice(0, 2),
    airlineName: null,
    flightDate: new Date(schedDep).toISOString().slice(0, 10),
    origin,
    destination,
    divertedTo: null,
    schedDep,
    schedArr: schedDep + durMin * MIN,
    actualDep: null,
    actualArr: null,
    delayMin: 0,
    status,
    source: 'manual',
    tripId: null,
    arrivalDayOffset: undefined,
  });
  if (!flight) throw new Error('insert');
  return flight;
}

/** Pretends to be adsbdb and adsb.lol: the aircraft follows the FakeProvider scenario, ZZ* are never in the feed. */
function fakeWorld(env: Env, opts: { adsbLol?: (url: URL) => Response | undefined } = {}) {
  const fake = new FakeProvider();
  return async (url: URL): Promise<Response> => {
    const last = decodeURIComponent(url.pathname.split('/').pop() ?? '');
    const flights = env.repo.list();
    if (url.hostname === 'api.adsbdb.com') {
      const f = flights.find((x) => x.flightNumber === last);
      if (!f) return json({ response: 'unknown callsign' }, 404);
      return json({
        response: {
          flightroute: {
            callsign_icao: callsignOf(f.flightNumber),
            airline: { iata: f.flightNumber.slice(0, 2), name: 'Test Air' },
            origin: { iata_code: f.origin.iata, icao_code: f.origin.icao },
            destination: { iata_code: f.destination.iata, icao_code: f.destination.icao },
          },
        },
      });
    }
    const forced = opts.adsbLol?.(url);
    if (forced) return forced;
    const f = flights.find((x) => callsignOf(x.flightNumber) === last);
    const obs =
      f && !f.flightNumber.startsWith('ZZ')
        ? await fake.observe(
            {
              flightNumber: f.flightNumber,
              callsign: last,
              origin: f.origin,
              destination: f.destination,
              schedDep: Date.parse(f.scheduledDeparture),
              schedArr: Date.parse(f.scheduledArrival),
            },
            new Date(env.now()),
          )
        : null;
    if (!obs) return json({ ac: [] });
    const { position: p } = obs;
    const age = (env.now() - obs.observedAt) / 1000;
    return json({
      ac: [
        {
          flight: `${last} `,
          lat: p.lat,
          lon: p.lon,
          alt_baro: obs.onGround ? 'ground' : p.altitudeFt,
          gs: p.groundSpeedKt,
          track: p.headingDeg,
          seen_pos: age,
        },
      ],
    });
  };
}

async function run(env: Env, tracker: Tracker, durationMs: number, each?: () => void): Promise<void> {
  for (let t = 0; t < durationMs; t += TICK) {
    env.advance(TICK);
    await tracker.tick();
    each?.();
  }
}

const status = (repo: FlightRepo, id: string) => repo.get(id)?.status;
afterEach(() => vi.unstubAllGlobals());

describe('24 h simulation on a fake clock (adsb.lol)', () => {
  it('stays under 400 requests per UTC day, keeps >= 120 s per flight, and lands the flights', async () => {
    const env = buildTestEnv();
    const af = addFlight(env, 'AF1234', 'CDG', 'JFK', 60, 480);
    const lh = addFlight(env, 'LH400', 'FRA', 'JFK', 9 * 60, 510); // crosses UTC midnight
    const ghost = addFlight(env, 'ZZ77', 'CDG', 'LHR', 30, 75);
    const cancelled = addFlight(env, 'AF6204', 'ORY', 'NCE', 90, 85, 'cancelled');
    const landed = addFlight(env, 'AF1680', 'CDG', 'LIS', -300, 155, 'landed');
    const trap = trapFetch(fakeWorld(env), env.now);
    const rt = createRuntime({
      provider: 'adsblol',
      db: env.db,
      airports: env.airports,
      repo: env.repo,
      logger: silentLogger,
      now: env.now,
    });

    await run(env, rt.tracker, 24 * HOUR);

    expect(trap.violations).toEqual([]);
    const feed = trap.calls.filter((c) => c.url.startsWith('https://api.adsb.lol/'));
    const perDay = new Map<string, number>();
    for (const c of feed) {
      const day = new Date(c.at).toISOString().slice(0, 10);
      perDay.set(day, (perDay.get(day) ?? 0) + 1);
    }
    expect(feed.length).toBeGreaterThan(50);
    expect(perDay.size).toBe(2);
    for (const n of perDay.values()) expect(n).toBeLessThanOrEqual(400);
    const quota = env.db
      .prepare("SELECT SUM(count) AS n, MAX(count) AS max FROM request_quota WHERE source = 'adsblol'")
      .get();
    expect(quota).toEqual({ n: feed.length, max: Math.max(...perDay.values()) });

    for (const callsign of ['AFR1234', 'DLH400', 'ZZZ77']) {
      const times = feed.filter((c) => c.url.endsWith(`/${callsign}`)).map((c) => c.at);
      expect(times.length).toBeGreaterThan(5);
      const gaps = times.slice(1).map((t, i) => t - (times[i] ?? 0));
      expect(Math.min(...gaps)).toBeGreaterThanOrEqual(120_000);
    }
    // Finished and cancelled flights are never polled.
    expect(feed.some((c) => c.url.endsWith('/AFR1680') || c.url.endsWith('/AFR6204'))).toBe(false);

    expect(env.repo.get(af.id)).toMatchObject({ status: 'landed', delayMinutes: 25, live: null });
    expect(status(env.repo, lh.id)).toBe('landed');
    // Never seen in the feed: stays scheduled, tracking stopped at the end of its window.
    expect(status(env.repo, ghost.id)).toBe('scheduled');
    expect(status(env.repo, cancelled.id)).toBe('cancelled');
    expect(status(env.repo, landed.id)).toBe('landed');
    // Window of ZZ77: 60 min before departure to 120 min after arrival, one poll per 5 min on the ground.
    const ghostPolls = feed.filter((c) => c.url.endsWith('/ZZZ77')).map((c) => c.at);
    expect(ghostPolls.length).toBeLessThanOrEqual(((60 + 75 + 120) * MIN) / 300_000 + 1);
    expect(Math.min(...ghostPolls)).toBeGreaterThanOrEqual(NOW_MS + (30 - 60) * MIN);
    expect(Math.max(...ghostPolls)).toBeLessThanOrEqual(NOW_MS + (30 + 75 + 120) * MIN);
  });

  it('polls nothing before the window opens and nothing after the landing', async () => {
    const env = buildTestEnv();
    addFlight(env, 'AF1234', 'CDG', 'JFK', 6 * 60, 480);
    const trap = trapFetch(fakeWorld(env), env.now);
    const rt = createRuntime({
      provider: 'adsblol',
      db: env.db,
      airports: env.airports,
      repo: env.repo,
      logger: silentLogger,
      now: env.now,
    });
    await run(env, rt.tracker, 4 * HOUR);
    expect(trap.calls).toEqual([]);
    const af = env.repo.list()[0];
    // The fake aircraft leaves 25 min late and lands 25 min late: 6 h + 8 h + 25 min after the start.
    for (let t = 0; t < 12 * HOUR && env.repo.get(af?.id ?? '')?.status !== 'landed'; t += TICK)
      await run(env, rt.tracker, TICK);
    expect(env.repo.get(af?.id ?? '')?.status).toBe('landed');
    expect(trap.calls.length).toBeGreaterThan(0);
    expect(trap.calls.every((c) => c.at >= NOW_MS + 5 * HOUR)).toBe(true);
    // The window stays open for two more hours: still not a single request.
    const afterLanding = trap.calls.length;
    await run(env, rt.tracker, 3 * HOUR);
    expect(trap.calls).toHaveLength(afterLanding);
  });
});

describe('scheduler behaviour', () => {
  it('backs off exponentially on errors, then resets after a success', async () => {
    const env = buildTestEnv();
    addFlight(env, 'AF1234', 'CDG', 'JFK', 10, 480);
    let failing = true;
    const trap = trapFetch(fakeWorld(env, { adsbLol: () => (failing ? json({}, 503) : undefined) }), env.now);
    const rt = createRuntime({
      provider: 'adsblol',
      db: env.db,
      airports: env.airports,
      repo: env.repo,
      logger: silentLogger,
      now: env.now,
    });

    await run(env, rt.tracker, 3 * HOUR, () => {
      if (env.now() > NOW_MS + 2 * HOUR) failing = false;
    });

    const feed = trap.calls.filter((c) => c.url.includes('adsb.lol')).map((c) => c.at);
    const gaps = feed.slice(1).map((t, i) => t - (feed[i] ?? 0));
    // 300 s base: 600, 1 200, 1 800 (cap), 1 800 ... each rounded up to the 30 s tick.
    expect(gaps.slice(0, 4)).toEqual([600_000, 1_200_000, 1_800_000, 1_800_000]);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(1_800_000);
    // After the first success the cadence is back to the normal intervals (<= 300 s).
    expect(gaps.at(-1)).toBeLessThanOrEqual(300_000);
  });

  it('waits for the next UTC day once the adsb.lol quota is spent', async () => {
    const env = buildTestEnv();
    addFlight(env, 'AF1234', 'CDG', 'JFK', 10, 24 * 60);
    const trap = trapFetch(fakeWorld(env), env.now);
    const provider = new AdsbLolProvider(env.db, { now: env.now, dailyLimit: 6 });
    const tracker = new Tracker({
      repo: env.repo,
      provider,
      callsignFor: async (n) => callsignOf(n),
      logger: silentLogger,
      now: env.now,
    });

    await run(env, tracker, 14 * HOUR);

    const days = trap.calls.map((c) => new Date(c.at).toISOString().slice(0, 10));
    expect(days.filter((d) => d === '2026-06-15')).toHaveLength(6);
    expect(days.filter((d) => d === '2026-06-16').length).toBeGreaterThan(0);
    expect(days.filter((d) => d === '2026-06-16').length).toBeLessThanOrEqual(6);
    expect(trap.violations).toEqual([]);
  });

  const vanishing = () => {
    const env = buildTestEnv();
    const af = addFlight(env, 'AF1234', 'CDG', 'JFK', 10, 480); // fake aircraft: lands 25 min late, at +515 min
    const state = { vanished: false };
    trapFetch(fakeWorld(env, { adsbLol: () => (state.vanished ? json({ ac: [] }) : undefined) }), env.now);
    const rt = createRuntime({
      provider: 'adsblol',
      db: env.db,
      airports: env.airports,
      repo: env.repo,
      logger: silentLogger,
      now: env.now,
    });
    return { env, af, state, rt };
  };

  it('keeps the estimate after a mid-flight coverage gap, then lands the flight at its expected arrival', async () => {
    const { env, af, state, rt } = vanishing();
    await run(env, rt.tracker, 3 * HOUR);
    expect(env.repo.get(af.id)).toMatchObject({ status: 'active', delayMinutes: 25 });
    expect(env.repo.get(af.id)?.live?.source).toBe('adsblol');
    state.vanished = true;
    // Mid-flight absence (coverage gap): still active, live kept for the estimate to take over.
    await run(env, rt.tracker, 2 * HOUR);
    expect(env.repo.get(af.id)).toMatchObject({ status: 'active' });
    // Near the expected arrival the same absence means the aircraft landed outside coverage. The last sighting
    // is hours old: it must not date the landing (it gave an arrival 5 h early and a delay of -310 min).
    await run(env, rt.tracker, 4 * HOUR);
    expect(env.repo.get(af.id)).toMatchObject({ status: 'landed', live: null, delayMinutes: 25 });
    expect(env.repo.get(af.id)?.actualArrival).toBe(new Date(Date.parse(af.scheduledArrival) + 25 * MIN).toISOString());
  });

  it('dates the landing of a flight that vanishes near its arrival from its last sighting', async () => {
    const { env, af, state, rt } = vanishing();
    await run(env, rt.tracker, 505 * MIN); // expected arrival is at +515 min
    state.vanished = true;
    const lastSeen = Date.parse(env.repo.get(af.id)?.live?.observedAt ?? '');
    expect(NOW_MS + 515 * MIN - lastSeen).toBeLessThanOrEqual(20 * MIN);
    await run(env, rt.tracker, 2 * HOUR);
    const done = env.repo.get(af.id);
    expect(done).toMatchObject({ status: 'landed', live: null });
    expect(done?.actualArrival).toBe(new Date(lastSeen).toISOString());
    expect(done?.delayMinutes).toBe(Math.round((lastSeen - Date.parse(af.scheduledArrival)) / MIN));
    expect(done?.delayMinutes).toBeGreaterThanOrEqual(5);
  });

  it('keeps two requests for a flight >= 120 s apart across restarts (crash loop)', async () => {
    for (const lifetime of [60_000, 130_000]) {
      const env = buildTestEnv();
      addFlight(env, 'AF1234', 'CDG', 'JFK', 10, 480);
      const trap = trapFetch(fakeWorld(env), env.now);
      let tracker: Tracker | null = null;
      for (let t = 0; t < 2 * HOUR; t += TICK) {
        // A new process (empty memory) every `lifetime` ms, as with `restart: unless-stopped`.
        if (tracker === null || t % lifetime < TICK) {
          tracker = createRuntime({
            provider: 'adsblol',
            db: env.db,
            airports: env.airports,
            repo: env.repo,
            logger: silentLogger,
            now: env.now,
          }).tracker;
        }
        env.advance(TICK);
        await tracker.tick();
      }
      const times = trap.calls.filter((c) => c.url.includes('adsb.lol')).map((c) => c.at);
      const gaps = times.slice(1).map((at, i) => at - (times[i] ?? 0));
      if (lifetime < 120_000) expect(times).toEqual([]);
      else expect(times.length).toBeGreaterThan(10);
      for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(120_000);
    }
  });

  it('closes out an active flight at the end of its window without any request', async () => {
    const env = buildTestEnv();
    const af = addFlight(env, 'AF1234', 'CDG', 'JFK', -700, 480, 'active');
    const trap = trapFetch(fakeWorld(env), env.now);
    const rt = createRuntime({
      provider: 'adsblol',
      db: env.db,
      airports: env.airports,
      repo: env.repo,
      logger: silentLogger,
      now: env.now,
    });
    await rt.tracker.tick();
    expect(trap.calls).toEqual([]);
    expect(env.repo.get(af.id)).toMatchObject({
      status: 'landed',
      actualArrival: new Date(NOW_MS - 220 * MIN).toISOString(),
    });
  });

  it('never throws: unknown callsign, provider errors and quota errors only back off', async () => {
    const env = buildTestEnv();
    addFlight(env, 'AF1234', 'CDG', 'JFK', 10, 480);
    const warnings: string[] = [];
    const logger = { ...silentLogger, warn: (m: string) => void warnings.push(m) };
    const unknown = new Tracker({
      repo: env.repo,
      provider: new FakeProvider(),
      callsignFor: async () => null,
      logger,
      now: env.now,
    });
    env.advance(HOUR);
    await expect(unknown.tick()).resolves.toBe(0);

    const boom = {
      ...new FakeProvider(),
      name: 'fake' as const,
      observe: async () => {
        throw new ProviderQuotaError('x');
      },
    } as unknown as FakeProvider;
    const quota = new Tracker({ repo: env.repo, provider: boom, callsignFor: async (n) => n, logger, now: env.now });
    env.advance(2 * MIN);
    await expect(quota.tick()).resolves.toBe(0);
    expect(warnings).toEqual(['tracking_poll_failed', 'tracking_quota_exhausted']);
  });

  it('logs no flight number, route or callsign, whatever the upstream answers', async () => {
    const answers = [
      () => json({}, 500),
      () => new Response('AFR1234: upstream maintenance CDG JFK', { status: 200 }),
      () => new Response('AFR1234 {"ac": [', { status: 200 }),
      () => json({ ac: 'AFR1234' }),
    ];
    for (const answer of answers) {
      const env = buildTestEnv();
      addFlight(env, 'AF1234', 'CDG', 'JFK', 10, 480);
      const lines: string[] = [];
      const log = (m: string, f?: Record<string, unknown>) => void lines.push(JSON.stringify({ m, ...f }));
      const logger = { debug: log, info: log, warn: log, error: log };
      vi.unstubAllGlobals();
      trapFetch(fakeWorld(env, { adsbLol: () => answer() }), env.now);
      const rt = createRuntime({
        provider: 'adsblol',
        db: env.db,
        airports: env.airports,
        repo: env.repo,
        logger,
        now: env.now,
      });
      await run(env, rt.tracker, 2 * HOUR);
      expect(lines.some((l) => l.includes('tracking_poll_failed'))).toBe(true);
      expect(lines.join('\n')).not.toMatch(/AF1234|AFR1234|CDG|JFK|upstream|maintenance/);
    }
  });
});

describe('fake scenario: scheduled → departed → landed with +25 min', () => {
  it('walks the three states with the delay shown, without any network call', async () => {
    const env = buildTestEnv();
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const af = addFlight(env, 'AF1234', 'CDG', 'JFK', 60, 480);
    const rt = createRuntime({
      provider: 'fake',
      db: env.db,
      airports: env.airports,
      repo: env.repo,
      logger: silentLogger,
      now: env.now,
    });
    const cookie = createSessionCookie(env.db, env.store);
    const shown = async () => {
      const res = await env.app.request(get(`/api/flights/${af.id}`, cookie));
      return (await res.json()) as Flight;
    };

    await run(env, rt.tracker, 30 * MIN);
    expect(await shown()).toMatchObject({ status: 'scheduled', delayMinutes: 0, live: null, actualDeparture: null });

    // Scheduled departure passes: the fake aircraft leaves 25 min late.
    await run(env, rt.tracker, 45 * MIN);
    expect((await shown()).status).toBe('scheduled');

    await run(env, rt.tracker, 15 * MIN);
    const flying = await shown();
    expect(flying).toMatchObject({ status: 'active', delayMinutes: 25 });
    expect(flying.live?.altitudeFt).toBe(36_000);
    expect(flying.live?.source).toBe('fake');
    expect(isLiveFresh(Date.parse(flying.live?.observedAt ?? ''), env.now())).toBe(true);
    expect(flightStatusDisplay(flying)).toEqual({ label: 'Retard +25 min', tone: 'delayed' });

    await run(env, rt.tracker, 4 * HOUR);
    expect(await shown()).toMatchObject({ status: 'active', delayMinutes: 25 });

    await run(env, rt.tracker, 5 * HOUR);
    const done = await shown();
    expect(done).toMatchObject({ status: 'landed', delayMinutes: 25, live: null });
    expect(Date.parse(done.actualArrival ?? '')).toBe(Date.parse(done.scheduledArrival) + 25 * MIN);
    expect(flightStatusDisplay(done).label).toBe('Retard +25 min');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('one active provider', () => {
  it('builds exactly the adapter named by FLAPS_PROVIDER and never touches the other one', async () => {
    const env = buildTestEnv();
    addFlight(env, 'AF1234', 'CDG', 'JFK', 10, 480);

    const trap: FetchTrap = trapFetch(fakeWorld(env), env.now);
    const real = createRuntime({
      provider: 'adsblol',
      db: env.db,
      airports: env.airports,
      repo: env.repo,
      logger: silentLogger,
      now: env.now,
    });
    expect(real.provider.name).toBe('adsblol');
    expect(real.provider).not.toBeInstanceOf(FakeProvider);
    env.advance(HOUR);
    await real.tracker.tick();
    expect(trap.calls.length).toBeGreaterThan(0);
    expect(trap.violations).toEqual([]);
    expect(trap.calls.every((c) => /^https:\/\/api\.adsb(\.lol|db\.com)\//.test(c.url))).toBe(true);

    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const spy = vi.spyOn(AdsbLolProvider.prototype, 'observe');
    const fake = createRuntime({
      provider: 'fake',
      db: env.db,
      airports: env.airports,
      repo: env.repo,
      logger: silentLogger,
      now: env.now,
    });
    expect(fake.provider.name).toBe('fake');
    expect(fake.provider).not.toBeInstanceOf(AdsbLolProvider);
    env.advance(HOUR);
    await fake.tracker.tick();
    expect(spy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('refuses a list of providers or an unknown one in the configuration', () => {
    for (const bad of ['fake,adsblol', 'fake adsblol', 'airplaneslive', 'opensky']) {
      expect(() => loadConfig({ FLAPS_PROVIDER: bad })).toThrow(ConfigError);
    }
    expect(loadConfig({ FLAPS_PROVIDER: 'adsblol' }).provider).toBe('adsblol');
  });

  it('builds adapters in src/server/runtime.ts only (no second adapter can be wired elsewhere)', () => {
    const offenders: string[] = [];
    const walk = (dir: URL) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const child = new URL(entry.name + (entry.isDirectory() ? '/' : ''), dir);
        if (entry.isDirectory()) walk(child);
        else if (/\.tsx?$/.test(entry.name) && !/\.test\.ts$/.test(entry.name)) {
          if (/new (AdsbLolProvider|FakeProvider)\(/.test(readFileSync(child, 'utf8'))) offenders.push(child.pathname);
        }
      }
    };
    walk(new URL('../src/', import.meta.url));
    expect(offenders.map((p) => p.split('/src/')[1]).sort()).toEqual([
      'mock/seed.ts', // fixture seeding only: reads FakeProvider's fixtures, never a feed
      'server/runtime.ts',
    ]);
  });
});
