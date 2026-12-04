import type { DatabaseSync } from 'node:sqlite';
import { isPlausiblePosition } from '../../shared/tracking.ts';
import type { FlightRecord } from '../../shared/types.ts';
import { DEFAULT_DAILY_QUOTA, RequestQuota } from '../lookup/quota.ts';
import { safeFetch } from '../net/allowlist.ts';
import { readBoundedJson } from '../net/json.ts';
import { APP_VERSION } from '../version.ts';
import { type FlightProvider, type Observation, ProviderQuotaError, type TrackQuery } from './types.ts';

const SOURCE = 'adsblol';
const BASE_URL = 'https://api.adsb.lol/v2/callsign/';
const CALLSIGN_RE = /^[A-Z0-9]{3,8}$/;
const DEFAULT_TIMEOUT_MS = 5_000;
export const MAX_ADSBLOL_RESPONSE_BYTES = 256 * 1024;
/** A position older than this is not worth showing: the aircraft is treated as absent from the feed. */
const MAX_POSITION_AGE_S = 300;

export interface AdsbLolOptions {
  now?: () => number;
  dailyLimit?: number;
  timeoutMs?: number;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function parseAircraft(raw: unknown, q: TrackQuery, nowMs: number): Observation | null {
  const list = (raw as { ac?: unknown } | null)?.ac;
  if (!Array.isArray(list)) throw new Error('unreadable_payload');
  const seen: Observation[] = [];
  for (const ac of list as Array<Record<string, unknown> | null>) {
    if (typeof ac?.flight !== 'string' || ac.flight.trim().toUpperCase() !== q.callsign) continue;
    const lat = num(ac.lat);
    const lon = num(ac.lon);
    const age = num(ac.seen_pos) ?? num(ac.seen) ?? 0;
    if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180 || age > MAX_POSITION_AGE_S) continue;
    const onGround = ac.alt_baro === 'ground';
    const altitudeFt = onGround ? 0 : (num(ac.alt_baro) ?? num(ac.alt_geom));
    const groundSpeedKt = num(ac.gs) ?? 0;
    const headingDeg = num(ac.track) ?? num(ac.true_heading);
    if (
      !onGround &&
      (altitudeFt === null || headingDeg === null || !isPlausiblePosition({ lat, lon }, q.origin, q.destination))
    ) {
      continue;
    }
    seen.push({
      observedAt: nowMs - age * 1000,
      onGround,
      position: { lat, lon, altitudeFt: altitudeFt ?? 0, groundSpeedKt, headingDeg: headingDeg ?? 0 },
    });
  }
  return seen.find((o) => !o.onGround) ?? seen[0] ?? null;
}

/**
 * adsb.lol (ODbL) live position by ICAO callsign. Server-only, via `safeFetch`, 5 s timeout, bounded body,
 * persistent daily quota. It has no schedule source: `getFlights()` is empty and times come from the user.
 */
export class AdsbLolProvider implements FlightProvider {
  readonly name = 'adsblol' as const;
  readonly #quota: RequestQuota;
  readonly #dailyLimit: number;
  readonly #timeoutMs: number;

  constructor(db: DatabaseSync, options: AdsbLolOptions = {}) {
    this.#quota = new RequestQuota(db, options.now ?? Date.now);
    this.#dailyLimit = options.dailyLimit ?? DEFAULT_DAILY_QUOTA;
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async getFlights(): Promise<readonly FlightRecord[]> {
    return [];
  }

  async getFlightByNumber(): Promise<FlightRecord | null> {
    return null;
  }

  async observe(query: TrackQuery, now: Date): Promise<Observation | null> {
    if (!CALLSIGN_RE.test(query.callsign)) throw new Error('invalid_callsign');
    if (!this.#quota.consume(SOURCE, this.#dailyLimit)) throw new ProviderQuotaError(SOURCE);
    const res = await safeFetch(`${BASE_URL}${query.callsign}`, {
      headers: { Accept: 'application/json', 'User-Agent': `Flaps/${APP_VERSION} (self-hosted)` },
      signal: AbortSignal.timeout(this.#timeoutMs),
    });
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`http_${res.status}`);
    }
    return parseAircraft(await readBoundedJson(res, MAX_ADSBLOL_RESPONSE_BYTES), query, now.getTime());
  }
}
