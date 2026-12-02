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
export const MAX_ADSBDB_RESPONSE_BYTES = 64 * 1024;
const MAX_AIRLINE_NAME_LEN = 80;
const MAX_AIRPORT_CODE_LEN = 4;
const AIRLINE_IATA_RE = /^[A-Z0-9]{2,3}$/;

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

function asNonEmptyString(v: unknown, maxLen: number): string | null {
  if (typeof v !== 'string') return null;
  const trimmed = v.trim();
  if (trimmed === '') return null;
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

function asCode(v: unknown, maxLen: number): string | null {
  if (typeof v !== 'string') return null;
  const trimmed = v.trim().toUpperCase();
  return trimmed !== '' && trimmed.length <= maxLen ? trimmed : null;
}

function resolveAirport(raw: unknown, airports: AirportIndex): AirportRef | null {
  if (!isRecord(raw)) return null;
  const iata = asCode(raw.iata_code, MAX_AIRPORT_CODE_LEN);
  if (iata) {
    const found = airports.get(iata);
    if (found) return found;
  }
  const icao = asCode(raw.icao_code, MAX_AIRPORT_CODE_LEN);
  return icao ? airports.getByIcao(icao) : null;
}

function parseAdsbdbBody(raw: unknown, flightNumber: string, airports: AirportIndex): RouteLookup | null {
  if (!isRecord(raw) || !isRecord(raw.response) || !isRecord(raw.response.flightroute)) return null;
  const route = raw.response.flightroute;
  const airlineObj = isRecord(route.airline) ? route.airline : null;
  const rawAirlineIata = asCode(airlineObj?.iata, 3);
  const airlineIata =
    rawAirlineIata && AIRLINE_IATA_RE.test(rawAirlineIata) ? rawAirlineIata : flightNumber.slice(0, 2);
  const airlineName = asNonEmptyString(airlineObj?.name, MAX_AIRLINE_NAME_LEN);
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

async function readBoundedJson(res: Response, maxBytes: number): Promise<unknown> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel();
    throw new Error('response_too_large');
  }
  if (!res.body) {
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new Error('response_too_large');
    return JSON.parse(text) as unknown;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error('response_too_large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(merged)) as unknown;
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
      payload = await readBoundedJson(res, MAX_ADSBDB_RESPONSE_BYTES);
    } catch {
      return { ok: false, reason: 'unavailable' };
    }

    const route = parseAdsbdbBody(payload, flightNumber, this.#airports);
    if (!route) return { ok: false, reason: 'unavailable' };

    this.#writeCache(flightNumber, 200, JSON.stringify(route), TTL_OK_MS);
    return { ok: true, route };
  }
}
