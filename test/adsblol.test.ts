import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeProvider } from '../src/mock/FakeProvider.ts';
import { AdsbLolProvider, MAX_ADSBLOL_RESPONSE_BYTES } from '../src/server/providers/adsblol.ts';
import { ProviderQuotaError, type TrackQuery } from '../src/server/providers/types.ts';
import { APP_VERSION } from '../src/server/version.ts';
import { buildTestEnv, NOW_MS } from './helpers.ts';

const QUERY: TrackQuery = {
  flightNumber: 'AF1234',
  callsign: 'AFR1234',
  origin: { lat: 49.0097, lon: 2.5479 },
  destination: { lat: 40.6398, lon: -73.7789 },
  schedDep: NOW_MS - 3 * 3_600_000,
  schedArr: NOW_MS + 5 * 3_600_000,
};
const NOW = new Date(NOW_MS);

const AIRBORNE = {
  hex: '39bda1',
  flight: 'AFR1234 ',
  lat: 52.1,
  lon: -30.4,
  alt_baro: 36000,
  gs: 484.6,
  track: 281.7,
  seen_pos: 12.5,
};
const feed = (...ac: unknown[]) => ({ now: NOW_MS, total: ac.length, ac });
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function setup(opts: { dailyLimit?: number; clock?: () => number } = {}) {
  const env = buildTestEnv();
  const provider = new AdsbLolProvider(env.db, { now: opts.clock ?? (() => NOW_MS), ...opts });
  return { ...env, provider };
}

afterEach(() => vi.unstubAllGlobals());

describe('AdsbLolProvider.observe', () => {
  it('requests the callsign endpoint through safeFetch and normalizes the aircraft', async () => {
    const fetchMock = vi.fn(async () => json(feed(AIRBORNE)));
    vi.stubGlobal('fetch', fetchMock);
    const { provider } = setup();

    const obs = await provider.observe(QUERY, NOW);

    expect(obs).toEqual({
      observedAt: NOW_MS - 12_500,
      onGround: false,
      position: { lat: 52.1, lon: -30.4, altitudeFt: 36000, groundSpeedKt: 484.6, headingDeg: 281.7 },
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.adsb.lol/v2/callsign/AFR1234');
    expect(init.redirect).toBe('error');
    expect((init.headers as Record<string, string>)['User-Agent']).toBe(`Flaps/${APP_VERSION} (self-hosted)`);
  });

  it('reports a ground aircraft, prefers the airborne one, and returns null when absent', async () => {
    const ground = { ...AIRBORNE, lat: 40.64, lon: -73.78, alt_baro: 'ground', gs: 12, track: undefined };
    const responses = [feed(ground), feed(ground, AIRBORNE), feed(), feed({ ...AIRBORNE, flight: 'DLH400' })];
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json(responses.shift())),
    );
    const { provider } = setup();

    expect(await provider.observe(QUERY, NOW)).toMatchObject({ onGround: true, position: { altitudeFt: 0 } });
    expect(await provider.observe(QUERY, NOW)).toMatchObject({ onGround: false, position: { lat: 52.1 } });
    expect(await provider.observe(QUERY, NOW)).toBeNull();
    expect(await provider.observe(QUERY, NOW)).toBeNull();
  });

  it('ignores stale, implausible and incomplete aircraft', async () => {
    const bad = [
      { ...AIRBORNE, seen_pos: 301 },
      { ...AIRBORNE, lat: -33.9, lon: 151.2 },
      { ...AIRBORNE, track: undefined },
      { ...AIRBORNE, alt_baro: undefined },
      { ...AIRBORNE, lat: undefined },
      { ...AIRBORNE, lat: 91 },
      null,
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json(feed(...bad))),
    );
    expect(await setup().provider.observe(QUERY, NOW)).toBeNull();
  });

  it('throws on HTTP errors, network errors, bad payloads and oversized bodies', async () => {
    const { provider } = setup();
    for (const impl of [
      async () => json({ message: 'rate limited' }, 429),
      async () => json({}, 500),
      async () => {
        throw new TypeError('fetch failed');
      },
      async () => new Response('<html>', { status: 200 }),
      async () => json({ ac: 'nope' }),
      async () => json(null),
      async () => new Response('{}', { headers: { 'content-length': String(MAX_ADSBLOL_RESPONSE_BYTES + 1) } }),
    ]) {
      vi.stubGlobal('fetch', vi.fn(impl));
      await expect(provider.observe(QUERY, NOW)).rejects.toBeInstanceOf(Error);
    }
  });

  it('never builds a URL from an invalid callsign', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { provider } = setup();
    for (const callsign of ['', 'AF', '../v0/x', 'AFR1234?x=1', 'afr1234', 'AFR 1234']) {
      await expect(provider.observe({ ...QUERY, callsign }, NOW)).rejects.toThrow('invalid_callsign');
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stops at the daily quota without calling the network and resumes the next UTC day', async () => {
    const fetchMock = vi.fn(async () => json(feed(AIRBORNE)));
    vi.stubGlobal('fetch', fetchMock);
    let clock = Date.UTC(2026, 5, 15, 23, 0, 0);
    const { provider, db } = setup({ dailyLimit: 2, clock: () => clock });

    await provider.observe(QUERY, NOW);
    await provider.observe(QUERY, NOW);
    await expect(provider.observe(QUERY, NOW)).rejects.toBeInstanceOf(ProviderQuotaError);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(db.prepare("SELECT count FROM request_quota WHERE source = 'adsblol'").get()).toEqual({ count: 2 });

    clock += 2 * 3_600_000;
    await provider.observe(QUERY, NOW);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('has no schedule data: getFlights is empty', async () => {
    const { provider } = setup();
    expect(await provider.getFlights()).toEqual([]);
    expect(await provider.getFlightByNumber()).toBeNull();
  });
});

describe('FakeProvider.observe', () => {
  const fake = new FakeProvider();
  const at = (min: number) => new Date(QUERY.schedDep + min * 60_000);

  it('follows the AF1234 fixture: absent, airborne from +25 min, on the ground after arrival + 25 min', async () => {
    expect(await fake.observe(QUERY, at(24))).toBeNull();
    const flying = await fake.observe(QUERY, at(25 + 240));
    expect(flying).toMatchObject({ onGround: false, position: { altitudeFt: 36000 } });
    expect(flying?.position.groundSpeedKt).toBeGreaterThan(350);
    const after = await fake.observe(QUERY, at(8 * 60 + 25));
    expect(after).toMatchObject({ onGround: true, position: { altitudeFt: 0, groundSpeedKt: 0 } });
    expect(after?.position.lat).toBeCloseTo(QUERY.destination.lat, 1);
  });

  it('uses no delay for a flight number outside the fixtures', async () => {
    const q = { ...QUERY, flightNumber: 'ZZ9' };
    expect(await fake.observe(q, at(-1))).toBeNull();
    expect(await fake.observe(q, at(0))).toMatchObject({ onGround: false });
  });
});
