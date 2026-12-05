import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdsbdbLookup, MAX_ADSBDB_RESPONSE_BYTES } from '../src/server/lookup/adsbdb.ts';
import { RequestQuota } from '../src/server/lookup/quota.ts';
import { APP_VERSION } from '../src/server/version.ts';
import type { RouteLookup } from '../src/shared/flights.ts';
import { buildTestEnv, createSessionCookie, get, NOW_MS } from './helpers.ts';

const ADSBDB_AF1234 = {
  response: {
    flightroute: {
      callsign: 'AFR1234',
      callsign_icao: 'AFR1234',
      callsign_iata: 'AF1234',
      airline: { iata: 'AF', name: 'Air France' },
      origin: { iata_code: 'CDG', icao_code: 'LFPG' },
      destination: { iata_code: 'JFK', icao_code: 'KJFK' },
    },
  },
};

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

afterEach(() => vi.unstubAllGlobals());

describe('AdsbdbLookup', () => {
  it('fetches route on cache miss, caches 200 for 7 days, and serves cached() without network', async () => {
    let clock = NOW_MS;
    const { db, airports } = buildTestEnv();
    const fetchMock = vi.fn(async () => jsonResponse(ADSBDB_AF1234));
    vi.stubGlobal('fetch', fetchMock);

    const lookup = new AdsbdbLookup(db, airports, { now: () => clock });
    expect(await lookup.cached('AF1234')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    const first = await lookup.lookup('AF1234');
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error('expected ok');
    expect(first.route.origin?.iata).toBe('CDG');
    expect(first.route.destination?.iata).toBe('JFK');
    expect(first.route.airline).toEqual({ iata: 'AF', name: 'Air France' });
    expect(first.route.source).toBe('adsbdb');
    expect(first.route.callsign).toBe('AFR1234');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [calledUrl, calledInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(calledUrl).toBe('https://api.adsbdb.com/v0/callsign/AF1234');
    expect(calledInit.redirect).toBe('error');
    expect((calledInit.headers as Record<string, string>)['User-Agent']).toBe(`Flaps/${APP_VERSION} (self-hosted)`);

    // Second lookup and cached() hit SQLite cache with zero extra network call.
    const second = await lookup.lookup('AF1234');
    expect(second).toEqual(first);
    expect(await lookup.cached('AF1234')).toEqual(first.route);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // After 7 days, cache expires and triggers a fresh call.
    clock += 7 * 86_400_000 + 1;
    expect(await lookup.cached('AF1234')).toBeNull();
    await lookup.lookup('AF1234');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('caches 404 responses for 24 h without re-querying the network', async () => {
    let clock = NOW_MS;
    const { db, airports } = buildTestEnv();
    const fetchMock = vi.fn(async () => jsonResponse({ response: 'unknown callsign' }, 404));
    vi.stubGlobal('fetch', fetchMock);

    const lookup = new AdsbdbLookup(db, airports, { now: () => clock });
    expect(await lookup.lookup('ZZ999')).toEqual({ ok: false, reason: 'not_found' });
    expect(await lookup.lookup('ZZ999')).toEqual({ ok: false, reason: 'not_found' });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    clock += 86_400_000 + 1;
    await lookup.lookup('ZZ999');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('returns unavailable on timeout, network error, 5xx, or malformed payload without caching', async () => {
    const { db, airports } = buildTestEnv();
    const lookup = new AdsbdbLookup(db, airports, { now: () => NOW_MS });

    // Timeout / abort error
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new DOMException('timed out', 'TimeoutError'))),
    );
    expect(await lookup.lookup('AF100')).toEqual({ ok: false, reason: 'unavailable' });

    // 503 upstream
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('down', { status: 503 })),
    );
    expect(await lookup.lookup('AF100')).toEqual({ ok: false, reason: 'unavailable' });

    // Malformed payload
    const malformedFetch = vi.fn(async () => jsonResponse({ response: { flightroute: { nope: true } } }));
    vi.stubGlobal('fetch', malformedFetch);
    expect(await lookup.lookup('AF100')).toEqual({ ok: false, reason: 'unavailable' });

    // Subsequent valid call succeeds (nothing was cached for errors)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(ADSBDB_AF1234)),
    );
    const ok = await lookup.lookup('AF100');
    expect(ok.ok).toBe(true);
  });

  it('enforces the 400 requests/UTC-day quota and blocks the 401st call without hitting fetch', async () => {
    let clock = NOW_MS;
    const { db, airports } = buildTestEnv();
    const quota = new RequestQuota(db, () => clock);
    for (let i = 0; i < 400; i += 1) {
      expect(quota.consume('adsbdb')).toBe(true);
    }
    expect(quota.count('adsbdb')).toBe(400);

    const fetchMock = vi.fn(async () => jsonResponse(ADSBDB_AF1234));
    vi.stubGlobal('fetch', fetchMock);
    const lookup = new AdsbdbLookup(db, airports, { now: () => clock });

    expect(await lookup.lookup('AF1234')).toEqual({ ok: false, reason: 'unavailable' });
    expect(fetchMock).not.toHaveBeenCalled();

    // Next UTC day resets the quota.
    clock += 86_400_000;
    const nextDay = await lookup.lookup('AF1234');
    expect(nextDay.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects oversized response bodies (Content-Length or streamed) and bounds retained strings', async () => {
    const { db, airports } = buildTestEnv();
    const lookup = new AdsbdbLookup(db, airports, { now: () => NOW_MS });

    // Oversized Content-Length header
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('{}', {
            status: 200,
            headers: { 'Content-Type': 'application/json', 'Content-Length': String(MAX_ADSBDB_RESPONSE_BYTES + 1) },
          }),
      ),
    );
    expect(await lookup.lookup('AF200')).toEqual({ ok: false, reason: 'unavailable' });

    // Oversized streamed body without Content-Length
    const hugeBody = JSON.stringify({
      response: {
        flightroute: {
          airline: { iata: 'AF', name: 'A'.repeat(MAX_ADSBDB_RESPONSE_BYTES + 128) },
          origin: { iata_code: 'CDG' },
          destination: { iata_code: 'JFK' },
        },
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(hugeBody, { status: 200 })),
    );
    expect(await lookup.lookup('AF201')).toEqual({ ok: false, reason: 'unavailable' });
    expect(await lookup.cached('AF201')).toBeNull();

    // Long airline name is capped to 80 chars and invalid airline IATA falls back to flight prefix
    const longName = 'Airlines '.repeat(20);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          response: {
            flightroute: {
              airline: { iata: 'INVALID_TOO_LONG', name: longName },
              origin: { iata_code: 'CDG' },
              destination: { iata_code: 'JFK' },
            },
          },
        }),
      ),
    );
    const bounded = await lookup.lookup('AF202');
    expect(bounded.ok).toBe(true);
    if (!bounded.ok) throw new Error('expected ok');
    expect(bounded.route.airline.iata).toBe('AF');
    expect(bounded.route.airline.name?.length).toBe(80);
  });

  it('wires GET /api/lookup/flight to AdsbdbLookup with 200, 404, and 503 responses', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/AF1234')) return jsonResponse(ADSBDB_AF1234);
      if (url.endsWith('/ZZ999')) return jsonResponse({ response: 'unknown' }, 404);
      return new Response('err', { status: 500 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const env = buildTestEnv();
    const lookup = new AdsbdbLookup(env.db, env.airports, { now: () => NOW_MS });
    const appEnv = buildTestEnv({ lookup });
    const cookie = createSessionCookie(appEnv.db, appEnv.store);

    const okRes = await appEnv.app.request(get('/api/lookup/flight?number=af1234', cookie));
    expect(okRes.status).toBe(200);
    const route = (await okRes.json()) as RouteLookup;
    expect(route.flightNumber).toBe('AF1234');
    expect(route.source).toBe('adsbdb');

    expect((await appEnv.app.request(get('/api/lookup/flight?number=ZZ999', cookie))).status).toBe(404);
    expect((await appEnv.app.request(get('/api/lookup/flight?number=LH999', cookie))).status).toBe(503);
  });

  it('extracts optional aircraftType and registration when adsbdb returns aircraft metadata', async () => {
    const { db, airports } = buildTestEnv();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          response: {
            ...ADSBDB_AF1234.response,
            aircraft: {
              type: 'Airbus A350-900',
              icao_type: 'A359',
              registration: 'f-htya',
            },
          },
        }),
      ),
    );
    const lookup = new AdsbdbLookup(db, airports, { now: () => NOW_MS });
    const res = await lookup.lookup('AF1234');
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error('expected ok');
    expect(res.route.aircraftType).toBe('Airbus A350-900');
    expect(res.route.registration).toBe('F-HTYA');
  });
});
