import type { DatabaseSync } from 'node:sqlite';
import type { AirportRef, RouteLookup } from '../../shared/flights.ts';
import type { AirportIndex } from '../airports.ts';
import { safeFetch } from '../net/allowlist.ts';
import { APP_VERSION } from '../version.ts';
import { DEFAULT_DAILY_QUOTA, RequestQuota } from './quota.ts';
import type { FlightLookup, LookupResult } from './types.ts';

const SOURCE = 'adsbdb';
const BASE_URL = 'https://api.adsbdb.com/v0/callsign/';
const TTL_OK_MS = 7 * 86_400_000;
const TTL_NOT_FOUND_MS = 86_400_000;
const DEFAULT_TIMEOUT_MS = 5_000;

interface CacheRow {
  status: number;
  body: string | null;
  expires_at: number;
}

export interface AdsbdbLookupOptions {
  now?: () => number;
  dailyLimit?: number;
  timeoutMs?: number;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function asNonEmptyString(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
}

function resolveAirport(raw: unknown, airports: AirportIndex): AirportRef | null {
  if (!isRecord(raw)) return null;
  const iata = asNonEmptyString(raw.iata_code)?.toUpperCase();
  if (iata) {
    const found = airports.get(iata);
    if (found) return found;
  }
  const icao = asNonEmptyString(raw.icao_code)?.toUpperCase();
  return icao ? airports.getByIcao(icao) : null;
}

function parseAdsbdbBody(raw: unknown, flightNumber: string, airports: AirportIndex): RouteLookup | null {
  if (!isRecord(raw) || !isRecord(raw.response) || !isRecord(raw.response.flightroute)) return null;
  const route = raw.response.flightroute;
  const airlineObj = isRecord(route.airline) ? route.airline : null;
  const airlineIata = asNonEmptyString(airlineObj?.iata)?.toUpperCase() ?? flightNumber.slice(0, 2);
  const airlineName = asNonEmptyString(airlineObj?.name);
  const origin = resolveAirport(route.origin, airports);
  const destination = resolveAirport(route.destination, airports);
  if (!origin && !destination) return null;
  return {
    flightNumber,
    airline: { iata: airlineIata, name: airlineName },
    origin,
    destination,
    source: 'adsbdb',
  };
}

/** Server-only route suggestion via api.adsbdb.com, with SQLite cache and daily UTC quota. */
export class AdsbdbLookup implements FlightLookup {
  readonly #db: DatabaseSync;
  readonly #airports: AirportIndex;
  readonly #quota: RequestQuota;
  readonly #now: () => number;
  readonly #dailyLimit: number;
  readonly #timeoutMs: number;

  constructor(db: DatabaseSync, airports: AirportIndex, options: AdsbdbLookupOptions = {}) {
    this.#db = db;
    this.#airports = airports;
    this.#now = options.now ?? Date.now;
    this.#quota = new RequestQuota(db, this.#now);
    this.#dailyLimit = options.dailyLimit ?? DEFAULT_DAILY_QUOTA;
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  #cacheKey(flightNumber: string): string {
    return `${SOURCE}:${flightNumber}`;
  }

  #readCache(flightNumber: string): CacheRow | null {
    const row = this.#db
      .prepare('SELECT status, body, expires_at FROM lookup_cache WHERE key = ?')
      .get(this.#cacheKey(flightNumber)) as CacheRow | undefined;
    if (!row || row.expires_at <= this.#now()) return null;
    return row;
  }

  #writeCache(flightNumber: string, status: number, body: string | null, ttlMs: number): void {
    const now = this.#now();
    this.#db
      .prepare(
        `INSERT INTO lookup_cache (key, status, body, fetched_at, expires_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           status = excluded.status,
           body = excluded.body,
           fetched_at = excluded.fetched_at,
           expires_at = excluded.expires_at`,
      )
      .run(this.#cacheKey(flightNumber), status, body, now, now + ttlMs);
  }

  async cached(flightNumber: string): Promise<RouteLookup | null> {
    const entry = this.#readCache(flightNumber);
    if (entry?.status !== 200 || !entry.body) return null;
    try {
      return JSON.parse(entry.body) as RouteLookup;
    } catch {
      return null;
    }
  }

  async lookup(flightNumber: string): Promise<LookupResult> {
    const entry = this.#readCache(flightNumber);
    if (entry) {
      if (entry.status === 404) return { ok: false, reason: 'not_found' };
      if (entry.status === 200 && entry.body) {
        try {
          return { ok: true, route: JSON.parse(entry.body) as RouteLookup };
        } catch {
          // Corrupt cache row: fall through to fresh fetch.
        }
      }
    }

    if (!this.#quota.consume(SOURCE, this.#dailyLimit)) {
      return { ok: false, reason: 'unavailable' };
    }

    let res: Response;
    try {
      res = await safeFetch(`${BASE_URL}${encodeURIComponent(flightNumber)}`, {
        headers: {
          Accept: 'application/json',
          'User-Agent': `Flaps/${APP_VERSION} (self-hosted)`,
        },
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch {
      return { ok: false, reason: 'unavailable' };
    }

    if (res.status === 404) {
      this.#writeCache(flightNumber, 404, null, TTL_NOT_FOUND_MS);
      return { ok: false, reason: 'not_found' };
    }
    if (!res.ok) {
      return { ok: false, reason: 'unavailable' };
    }

    let payload: unknown;
    try {
      payload = await res.json();
    } catch {
      return { ok: false, reason: 'unavailable' };
    }

    const route = parseAdsbdbBody(payload, flightNumber, this.#airports);
    if (!route) return { ok: false, reason: 'unavailable' };

    this.#writeCache(flightNumber, 200, JSON.stringify(route), TTL_OK_MS);
    return { ok: true, route };
  }
}
