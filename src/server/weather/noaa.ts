import type { DatabaseSync } from 'node:sqlite';
import type { FlightCategory, Phenomenon, SkyCover, WeatherObs } from '../../shared/weather.ts';
import { DEFAULT_DAILY_QUOTA, RequestQuota } from '../lookup/quota.ts';
import { safeFetch } from '../net/allowlist.ts';
import { readBoundedJson } from '../net/json.ts';
import { APP_VERSION } from '../version.ts';
import type { WeatherService } from './types.ts';

const SOURCE = 'noaa';
const BASE_URL = 'https://aviationweather.gov/api/data/metar?ids=';
const ICAO_RE = /^[A-Z0-9]{4}$/;
const MAX_STATIONS = 4;
const TTL_OK_MS = 10 * 60_000;
/** After a failure the same airports are not requested again for a minute. */
const TTL_FAIL_MS = 60_000;
const DEFAULT_TIMEOUT_MS = 5_000;
export const MAX_NOAA_RESPONSE_BYTES = 256 * 1024;

const SKY: Record<string, SkyCover> = {
  SKC: 'clear',
  CLR: 'clear',
  NCD: 'clear',
  CAVOK: 'clear',
  FEW: 'few',
  SCT: 'scattered',
  BKN: 'broken',
  OVC: 'overcast',
  VV: 'overcast',
};
const SKY_ORDER: SkyCover[] = ['clear', 'few', 'scattered', 'broken', 'overcast'];
// First match wins: the most disruptive phenomenon is listed first.
const PHENOMENA: Array<[RegExp, Phenomenon]> = [
  [/TS/, 'thunderstorm'],
  [/SN|SG|PL|GS/, 'snow'],
  [/RA/, 'rain'],
  [/DZ/, 'drizzle'],
  [/FG/, 'fog'],
  [/BR|HZ/, 'mist'],
];
const CATEGORIES = new Set<string>(['VFR', 'MVFR', 'IFR', 'LIFR']);

export interface NoaaOptions {
  now?: () => number;
  dailyLimit?: number;
  timeoutMs?: number;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function toObs(raw: unknown): WeatherObs | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const obsTime = num(r.obsTime);
  if (typeof r.icaoId !== 'string' || obsTime === null) return null;
  const covers = (Array.isArray(r.clouds) ? r.clouds : [])
    .map((c) => SKY[String((c as { cover?: unknown } | null)?.cover)])
    .filter((c): c is SkyCover => c !== undefined);
  const sky = covers.sort((a, b) => SKY_ORDER.indexOf(b) - SKY_ORDER.indexOf(a))[0] ?? null;
  const wx = typeof r.wxString === 'string' ? r.wxString : '';
  const wspd = num(r.wspd);
  return {
    icao: r.icaoId,
    observedAt: new Date(obsTime * 1000).toISOString(),
    tempC: num(r.temp),
    windDirDeg: wspd === 0 ? null : num(r.wdir),
    windKt: wspd,
    gustKt: num(r.wgst),
    sky,
    phenomenon: PHENOMENA.find(([re]) => re.test(wx))?.[1] ?? null,
    category: typeof r.fltCat === 'string' && CATEGORIES.has(r.fltCat) ? (r.fltCat as FlightCategory) : null,
  };
}

/** The most recent report of each station in a METAR JSON array. */
export function parseMetars(payload: unknown): Map<string, WeatherObs> {
  const latest = new Map<string, WeatherObs>();
  for (const raw of Array.isArray(payload) ? payload : []) {
    const obs = toObs(raw);
    const known = obs && latest.get(obs.icao);
    if (obs && (!known || obs.observedAt > known.observedAt)) latest.set(obs.icao, obs);
  }
  return latest;
}

/**
 * Server-side proxy of aviationweather.gov METARs (the API sends no CORS headers). One request per batch of
 * uncached airports, SQLite cache of 10 min, own quota counter (`noaa`, 400/day). Failures degrade to `null`.
 */
export class NoaaWeather implements WeatherService {
  readonly #db: DatabaseSync;
  readonly #now: () => number;
  readonly #quota: RequestQuota;
  readonly #dailyLimit: number;
  readonly #timeoutMs: number;
  readonly #inflight = new Map<string, Promise<Record<string, WeatherObs | null>>>();

  constructor(db: DatabaseSync, options: NoaaOptions = {}) {
    this.#db = db;
    this.#now = options.now ?? Date.now;
    this.#quota = new RequestQuota(db, this.#now);
    this.#dailyLimit = options.dailyLimit ?? DEFAULT_DAILY_QUOTA;
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  #key = (icao: string) => `${SOURCE}:metar:${icao}`;

  #write(icao: string, status: number, obs: WeatherObs | null, ttlMs: number): void {
    const now = this.#now();
    this.#db
      .prepare(
        `INSERT INTO lookup_cache (key, status, body, fetched_at, expires_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET status = excluded.status, body = excluded.body,
           fetched_at = excluded.fetched_at, expires_at = excluded.expires_at`,
      )
      .run(this.#key(icao), status, obs ? JSON.stringify(obs) : null, now, now + ttlMs);
  }

  /** Fresh cache entry: an observation, `null` for a cached "no report" / failure, `undefined` for a miss. */
  #read(icao: string): WeatherObs | null | undefined {
    const row = this.#db
      .prepare('SELECT status, body, expires_at FROM lookup_cache WHERE key = ?')
      .get(this.#key(icao)) as { status: number; body: string | null; expires_at: number } | undefined;
    if (!row || row.expires_at <= this.#now()) return undefined;
    if (row.status !== 200) return null;
    try {
      const obs = JSON.parse(row.body ?? '') as WeatherObs | null;
      return typeof obs?.icao === 'string' ? obs : undefined;
    } catch {
      return undefined; // corrupted row: fetched again and overwritten
    }
  }

  async get(icaos: readonly string[]): Promise<Record<string, WeatherObs | null>> {
    const ids = [...new Set(icaos.filter((i) => ICAO_RE.test(i)))].slice(0, MAX_STATIONS);
    const out: Record<string, WeatherObs | null> = {};
    const missing: string[] = [];
    for (const id of ids) {
      const cached = this.#read(id);
      if (cached === undefined) missing.push(id);
      else out[id] = cached;
    }
    if (missing.length === 0) return out;
    // Simultaneous calls for the same airports share one request (and one unit of quota).
    const key = [...missing].sort().join(',');
    let batch = this.#inflight.get(key);
    if (!batch) {
      batch = this.#fetch(missing).finally(() => this.#inflight.delete(key));
      this.#inflight.set(key, batch);
    }
    return { ...out, ...(await batch) };
  }

  async #fetch(missing: string[]): Promise<Record<string, WeatherObs | null>> {
    const out: Record<string, WeatherObs | null> = Object.fromEntries(missing.map((id) => [id, null]));
    if (!this.#quota.consume(SOURCE, this.#dailyLimit)) return out;
    try {
      const res = await safeFetch(`${BASE_URL}${missing.join(',')}&format=json&hours=3`, {
        headers: { Accept: 'application/json', 'User-Agent': `Flaps/${APP_VERSION} (self-hosted)` },
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
      if (!res.ok) {
        await res.body?.cancel();
        throw new Error(`http_${res.status}`);
      }
      // 204 = no report for any of the stations.
      const found = parseMetars(res.status === 204 ? [] : await readBoundedJson(res, MAX_NOAA_RESPONSE_BYTES));
      for (const id of missing) {
        const obs = found.get(id) ?? null;
        out[id] = obs;
        this.#write(id, obs ? 200 : 404, obs, TTL_OK_MS);
      }
    } catch {
      for (const id of missing) this.#write(id, 503, null, TTL_FAIL_MS);
    }
    return out;
  }
}
