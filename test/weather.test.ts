import { afterEach, describe, expect, it, vi } from 'vitest';
import { APP_VERSION } from '../src/server/version.ts';
import { MAX_NOAA_RESPONSE_BYTES, NoaaWeather, parseMetars } from '../src/server/weather/noaa.ts';
import { buildTestEnv, createSessionCookie, get, NOW_MS, trapFetch } from './helpers.ts';

const MIN = 60_000;
const obsTime = (minutesAgo: number) => Math.floor((NOW_MS - minutesAgo * MIN) / 1000);

const KJFK = {
  icaoId: 'KJFK',
  obsTime: obsTime(12),
  temp: 18.3,
  dewp: 11.7,
  wdir: 270,
  wspd: 12,
  wgst: 21,
  wxString: '-RA BR',
  clouds: [
    { cover: 'FEW', base: 2500 },
    { cover: 'BKN', base: 4000 },
  ],
  fltCat: 'MVFR',
  rawOb: 'METAR KJFK ...',
};
const LFPG = {
  icaoId: 'LFPG',
  obsTime: obsTime(5),
  temp: 9,
  wdir: 'VRB',
  wspd: 3,
  clouds: [{ cover: 'CLR' }],
  fltCat: 'VFR',
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
afterEach(() => vi.unstubAllGlobals());

describe('parseMetars', () => {
  it('normalizes a METAR and keeps the most recent report of a station', () => {
    const older = { ...KJFK, obsTime: obsTime(70), temp: 25 };
    const got = parseMetars([older, KJFK, LFPG]);
    expect(got.get('KJFK')).toEqual({
      icao: 'KJFK',
      observedAt: new Date(obsTime(12) * 1000).toISOString(),
      tempC: 18.3,
      windDirDeg: 270,
      windKt: 12,
      gustKt: 21,
      sky: 'broken',
      phenomenon: 'rain',
      category: 'MVFR',
    });
    expect(got.get('LFPG')).toMatchObject({
      windDirDeg: null,
      windKt: 3,
      gustKt: null,
      sky: 'clear',
      phenomenon: null,
    });
  });

  it('reads a variable wind from a missing or null direction, and survives a stray string', () => {
    for (const wdir of [undefined, null, 'VRB']) {
      expect(parseMetars([{ ...LFPG, wdir }]).get('LFPG')).toMatchObject({ windDirDeg: null, windKt: 3 });
    }
  });

  it('maps phenomena by severity and ignores unusable entries', () => {
    const wx = (wxString: string) => parseMetars([{ ...LFPG, wxString }]).get('LFPG')?.phenomenon;
    expect(wx('+TSRA')).toBe('thunderstorm');
    expect(wx('SN')).toBe('snow');
    expect(wx('DZ')).toBe('drizzle');
    expect(wx('FG')).toBe('fog');
    expect(wx('HZ')).toBe('mist');
    expect(parseMetars([null, 3, {}, { icaoId: 'KJFK' }, { icaoId: 1, obsTime: 1 }]).size).toBe(0);
    expect(parseMetars('nope').size).toBe(0);
    expect(
      parseMetars([{ ...LFPG, wspd: 0, wdir: 0, fltCat: 'XX', clouds: [{ cover: '??' }] }]).get('LFPG'),
    ).toMatchObject({
      windDirDeg: null,
      sky: null,
      category: null,
    });
  });
});

describe('NoaaWeather', () => {
  const setup = (opts: { dailyLimit?: number } = {}) => {
    const env = buildTestEnv();
    return { ...env, noaa: new NoaaWeather(env.db, { now: env.now, ...opts }) };
  };

  it('fetches several airports in one request, then serves them from the 10 min cache', async () => {
    const { noaa, advance, now } = setup();
    const trap = trapFetch(() => json([KJFK, LFPG]), now);

    const first = await noaa.get(['KJFK', 'LFPG']);
    expect(first.KJFK?.tempC).toBe(18.3);
    expect(first.LFPG?.windKt).toBe(3);
    expect(trap.calls.map((c) => c.url)).toEqual([
      'https://aviationweather.gov/api/data/metar?ids=KJFK,LFPG&format=json&hours=3',
    ]);

    advance(9 * MIN);
    expect((await noaa.get(['LFPG', 'KJFK'])).KJFK?.tempC).toBe(18.3);
    expect(trap.calls).toHaveLength(1);

    advance(2 * MIN);
    await noaa.get(['KJFK']);
    expect(trap.calls).toHaveLength(2);
    expect(trap.calls[1]?.url).toContain('ids=KJFK&');
    expect(trap.violations).toEqual([]);
  });

  it('sends the generic User-Agent and refuses redirects', async () => {
    const { noaa } = setup();
    const fetchMock = vi.fn(async () => json([KJFK]));
    vi.stubGlobal('fetch', fetchMock);
    await noaa.get(['KJFK']);
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Record<string, string>)['User-Agent']).toBe(`Flaps/${APP_VERSION} (self-hosted)`);
    expect(init.redirect).toBe('error');
  });

  it('caches an airport without report for 10 min and answers null', async () => {
    const { noaa, advance, now } = setup();
    const trap = trapFetch(() => json([KJFK]), now);
    expect((await noaa.get(['KJFK', 'LFPG'])).LFPG).toBeNull();
    advance(5 * MIN);
    expect((await noaa.get(['LFPG'])).LFPG).toBeNull();
    expect(trap.calls).toHaveLength(1);
  });

  it('degrades to null on every failure and retries after one minute', async () => {
    const { noaa, advance, now } = setup();
    const failures: Array<() => Response | Promise<Response>> = [
      () => json({}, 500),
      () => json({}, 429),
      () => new Response('<html>', { status: 200 }),
      () => new Response('{}', { headers: { 'content-length': String(MAX_NOAA_RESPONSE_BYTES + 1) } }),
      () => {
        throw new TypeError('fetch failed');
      },
    ];
    for (const failure of failures) {
      trapFetch(failure, now);
      expect(await noaa.get(['KJFK'])).toEqual({ KJFK: null });
      advance(61_000);
    }
    const trap = trapFetch(() => json([KJFK]), now);
    expect((await noaa.get(['KJFK'])).KJFK?.icao).toBe('KJFK');
    expect(trap.calls).toHaveLength(1);
  });

  it('does not hammer NOAA after a failure within the same minute', async () => {
    const { noaa, now } = setup();
    const trap = trapFetch(() => json({}, 503), now);
    await noaa.get(['KJFK']);
    await noaa.get(['KJFK']);
    expect(trap.calls).toHaveLength(1);
  });

  it('shares one request and one unit of quota between simultaneous calls for the same airports', async () => {
    const { noaa, now, db } = setup();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const trap = trapFetch(async () => {
      await gate;
      return json([KJFK, LFPG]);
    }, now);
    const calls = [noaa.get(['KJFK', 'LFPG']), noaa.get(['LFPG', 'KJFK']), noaa.get(['KJFK', 'LFPG'])];
    release();
    const results = await Promise.all(calls);
    expect(trap.calls).toHaveLength(1);
    for (const r of results) expect(r.KJFK?.tempC).toBe(18.3);
    expect(db.prepare("SELECT count FROM request_quota WHERE source = 'noaa'").get()).toEqual({ count: 1 });
    // The batch is forgotten once settled: a later miss fetches again.
    trapFetch(() => json([KJFK]), now);
    expect((await noaa.get(['KBOS'])).KBOS).toBeNull();
  });

  it('treats a corrupted cache row as a miss instead of throwing', async () => {
    const { noaa, now, db } = setup();
    const trap = trapFetch(() => json([KJFK]), now);
    const put = db.prepare(
      'INSERT INTO lookup_cache (key, status, body, fetched_at, expires_at) VALUES (?, 200, ?, 0, ?)',
    );
    put.run('noaa:metar:KJFK', '{"icao": "KJF', NOW_MS + 600_000);
    expect((await noaa.get(['KJFK'])).KJFK?.tempC).toBe(18.3);
    expect(trap.calls).toHaveLength(1);
    // Valid JSON of the wrong shape, and a 200 row without body, are misses too.
    for (const body of ['"nope"', 'null', null]) {
      db.prepare('UPDATE lookup_cache SET body = ?, expires_at = ? WHERE key = ?').run(
        body,
        NOW_MS + 600_000,
        'noaa:metar:KJFK',
      );
      expect((await noaa.get(['KJFK'])).KJFK?.icao).toBe('KJFK');
    }
    expect(trap.calls).toHaveLength(4);
  });

  it('treats 204 as no report, and filters invalid codes without a request', async () => {
    const { noaa, now } = setup();
    const trap = trapFetch(() => new Response(null, { status: 204 }), now);
    expect(await noaa.get(['KJFK'])).toEqual({ KJFK: null });
    expect(await noaa.get(['', 'JFK', 'KJFK?x=1', '../../etc'])).toEqual({});
    expect(trap.calls).toHaveLength(1);
  });

  it('limits a request to 4 airports', async () => {
    const { noaa, now } = setup();
    const trap = trapFetch(() => json([]), now);
    const got = await noaa.get(['KJFK', 'LFPG', 'EGLL', 'KBOS', 'KLAX']);
    expect(Object.keys(got)).toHaveLength(4);
    expect(trap.calls[0]?.url).toContain('ids=KJFK,LFPG,EGLL,KBOS&');
  });

  it('has its own persistent daily quota, then stays silent without calling NOAA', async () => {
    const { noaa, advance, now, db } = setup({ dailyLimit: 2 });
    const trap = trapFetch(() => json([KJFK]), now);
    for (const icao of ['KBOS', 'EGLL', 'LFPG']) {
      advance(11 * MIN);
      await noaa.get([icao]);
    }
    expect(trap.calls).toHaveLength(2);
    expect(db.prepare("SELECT count FROM request_quota WHERE source = 'noaa'").get()).toEqual({ count: 2 });
    advance(24 * 60 * MIN);
    await noaa.get(['KBOS']);
    expect(trap.calls).toHaveLength(3);
  });
});

describe('GET /api/weather', () => {
  it('requires a session', async () => {
    const { app } = buildTestEnv();
    expect((await app.request(get('/api/weather?airports=CDG'))).status).toBe(401);
  });

  it('answers by IATA code from the fake weather, with null for an unknown airport', async () => {
    const { app, db, store } = buildTestEnv();
    const cookie = createSessionCookie(db, store);
    const res = await app.request(get('/api/weather?airports=cdg,JFK,ZZZ', cookie));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, { icao: string } | null>;
    expect(Object.keys(body)).toEqual(['CDG', 'JFK', 'ZZZ']);
    expect(body.CDG?.icao).toBe('LFPG');
    expect(body.JFK?.icao).toBe('KJFK');
    expect(body.ZZZ).toBeNull();
  });

  it('rejects malformed or oversized lists', async () => {
    const { app, db, store } = buildTestEnv();
    const cookie = createSessionCookie(db, store);
    for (const q of ['', 'CD', 'CDG,,JFK', 'CDG,JFK,LHR,LAX,BOS', 'CDG;JFK']) {
      expect((await app.request(get(`/api/weather?airports=${encodeURIComponent(q)}`, cookie))).status).toBe(400);
    }
  });

  it('returns nulls, not an error, when the weather service has nothing', async () => {
    const { app, db, store } = buildTestEnv({ weather: { get: async () => ({}) } });
    const cookie = createSessionCookie(db, store);
    const res = await app.request(get('/api/weather?airports=CDG,JFK', cookie));
    expect(await res.json()).toEqual({ CDG: null, JFK: null });
  });
});
