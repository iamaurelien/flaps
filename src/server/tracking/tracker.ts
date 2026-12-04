import type { Flight } from '../../shared/flights.ts';
import { haversineKm } from '../../shared/geo.ts';
import {
  estimateDelayMinutes,
  MIN_AIRBORNE_INTERVAL_MS,
  nextPollDelayMs,
  nextUtcMidnight,
  type TrackingPhase,
  trackingWindow,
} from '../../shared/tracking.ts';
import type { FlightRepo } from '../flights/repo.ts';
import type { Logger } from '../logger.ts';
import { type FlightProvider, type Observation, ProviderQuotaError } from '../providers/types.ts';
import type { FlightTransitionNotifier } from '../push/service.ts';

const TICK_MS = 30_000;
const MINUTE_MS = 60_000;
/** Successful polls without the aircraft, near the expected arrival, before a flight is declared landed. */
const ABSENT_POLLS_BEFORE_LANDED = 3;
const LANDING_LEAD_MS = 20 * MINUTE_MS;
/** A "ground" report counts as the landing only near the destination (the callsign may be reused elsewhere). */
const LANDING_RADIUS_KM = 100;

export interface TrackerDeps {
  repo: FlightRepo;
  /** The single active provider. */
  provider: FlightProvider;
  /** ICAO callsign of a flight number (adsbdb for adsb.lol), null when unknown. */
  callsignFor: (flightNumber: string) => Promise<string | null>;
  logger: Logger;
  now: () => number;
  notifier?: FlightTransitionNotifier;
}

interface FlightState {
  nextAt: number;
  failures: number;
  misses: number;
  callsign: string | null;
}

const ms = (iso: string): number => Date.parse(iso);

/**
 * Server-side tracking scheduler. `tick()` polls the provider only for unfinished flights inside their
 * window and whose own interval has elapsed; one request at a time. Errors never escape: they back off,
 * and the app keeps showing the estimate. Flight identifiers and routes are never logged.
 */
export class Tracker {
  readonly #deps: TrackerDeps;
  readonly #state = new Map<string, FlightState>();
  /**
   * Per-flight timers live in memory only. After a restart no request is sent for the first 120 s, so two
   * requests for the same flight are never closer than the floor, whatever the restart rate. The backoff
   * counters do restart from zero.
   */
  readonly #notBefore: number;
  readonly #pending = new Set<Promise<void>>();
  #notifyErrors = 0;
  #busy = false;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(deps: TrackerDeps) {
    this.#deps = deps;
    this.#notBefore = deps.now() + MIN_AIRBORNE_INTERVAL_MS;
  }

  get notificationErrors(): number {
    return this.#notifyErrors;
  }

  async flushNotifications(): Promise<void> {
    await Promise.all([...this.#pending]);
  }

  /** One scheduling pass. Returns the number of provider requests attempted. */
  async tick(): Promise<number> {
    if (this.#busy) return 0;
    this.#busy = true;
    try {
      const { repo, now } = this.#deps;
      const flights = repo.listTrackable(now());
      const ids = new Set(flights.map((f) => f.id));
      for (const id of this.#state.keys()) if (!ids.has(id)) this.#state.delete(id);
      // Airborne flights first: they are the ones the quota must not starve.
      flights.sort((a, b) => Number(b.status === 'active') - Number(a.status === 'active'));
      let polls = 0;
      for (const flight of flights) polls += await this.#track(flight);
      return polls;
    } finally {
      this.#busy = false;
    }
  }

  start(): void {
    if (this.#timer !== undefined) return;
    const loop = () => {
      this.tick()
        .catch((err: unknown) => this.#deps.logger.error('tracker_tick_failed', { reason: errorReason(err) }))
        .finally(() => {
          if (this.#timer !== undefined) this.#timer = setTimeout(loop, TICK_MS).unref();
        });
    };
    this.#timer = setTimeout(loop, 0).unref();
  }

  stop(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  async #track(flight: Flight): Promise<number> {
    const { now, provider } = this.#deps;
    const nowMs = now();
    const schedArr = ms(flight.scheduledArrival);
    const window = trackingWindow({
      schedDep: ms(flight.scheduledDeparture),
      schedArr,
      delayMin: flight.delayMinutes,
      status: flight.status,
    });
    if (!window || nowMs < window.start) return 0;
    if (nowMs > window.end) {
      // Window closed on a flight still "active": stop tracking, assume it arrived as estimated.
      if (flight.status === 'active') this.#land(flight, schedArr + flight.delayMinutes * MINUTE_MS, true);
      return 0;
    }

    const state = this.#state.get(flight.id) ?? { nextAt: 0, failures: 0, misses: 0, callsign: null };
    this.#state.set(flight.id, state);
    if (nowMs < state.nextAt || nowMs < this.#notBefore) return 0;
    const phase: TrackingPhase = flight.status === 'active' ? 'airborne' : 'ground';
    const dest = flight.divertedTo ?? flight.destination;

    try {
      state.callsign ??= await this.#deps.callsignFor(flight.flightNumber);
      if (!state.callsign) throw new Error('callsign_unresolved');
      const obs = await provider.observe(
        {
          flightNumber: flight.flightNumber,
          callsign: state.callsign,
          origin: flight.origin,
          destination: dest,
          schedDep: ms(flight.scheduledDeparture),
          schedArr,
        },
        new Date(nowMs),
      );
      state.failures = 0;
      state.nextAt = nowMs + nextPollDelayMs(obs && !obs.onGround ? 'airborne' : phase, 0);
      this.#apply(flight, state, obs, nowMs);
      return 1;
    } catch (err) {
      if (err instanceof ProviderQuotaError) {
        state.nextAt = nextUtcMidnight(nowMs);
        this.#deps.logger.warn('tracking_quota_exhausted', {});
        return 0;
      }
      state.failures += 1;
      state.nextAt = nowMs + nextPollDelayMs(phase, state.failures);
      this.#deps.logger.warn('tracking_poll_failed', { reason: errorReason(err), failures: state.failures });
      return state.callsign ? 1 : 0;
    }
  }

  #apply(flight: Flight, state: FlightState, obs: Observation | null, nowMs: number): void {
    const { repo } = this.#deps;
    const dest = flight.divertedTo ?? flight.destination;
    const schedArr = ms(flight.scheduledArrival);
    if (obs === null) {
      state.misses += 1;
      const expectedArrival = schedArr + flight.delayMinutes * MINUTE_MS;
      if (
        flight.status === 'active' &&
        state.misses >= ABSENT_POLLS_BEFORE_LANDED &&
        nowMs >= expectedArrival - LANDING_LEAD_MS
      ) {
        // The last sighting dates the landing only when it was close to the expected arrival; after a coverage
        // gap it would pull the arrival back by the whole gap (and the delay far below zero).
        const lastSeen = flight.live ? ms(flight.live.observedAt) : Number.NaN;
        const closeToArrival = expectedArrival - lastSeen <= LANDING_LEAD_MS;
        if (closeToArrival) this.#land(flight, lastSeen, false);
        else this.#land(flight, expectedArrival, true);
      }
      return;
    }
    state.misses = 0;
    const { position } = obs;
    if (obs.onGround) {
      if (
        flight.status === 'active' &&
        haversineKm(position.lat, position.lon, dest.lat, dest.lon) <= LANDING_RADIUS_KM
      ) {
        this.#land(flight, obs.observedAt, false);
      }
      return;
    }
    const actualDep = flight.actualDeparture ? ms(flight.actualDeparture) : obs.observedAt;
    const delayMin = estimateDelayMinutes({
      schedDep: ms(flight.scheduledDeparture),
      schedArr,
      actualDep,
      nowMs: obs.observedAt,
      position,
      destination: dest,
    });
    repo.saveLive(flight.id, { ...position, source: this.#deps.provider.name }, obs.observedAt);
    repo.applyTracking(flight.id, { status: 'active', actualDep, delayMin });
    if (flight.status !== 'active') this.#notify(flight, 'active', delayMin);
  }

  /** Marks the flight landed at `atMs`; the delay becomes the arrival delay unless `keepDelay`. */
  #land(flight: Flight, atMs: number, keepDelay: boolean): void {
    const { repo } = this.#deps;
    const delayMin = keepDelay ? flight.delayMinutes : Math.round((atMs - ms(flight.scheduledArrival)) / MINUTE_MS);
    repo.applyTracking(flight.id, { status: 'landed', actualArr: atMs, delayMin });
    repo.clearLive(flight.id);
    this.#state.delete(flight.id);
    this.#notify(flight, 'landed', delayMin);
  }

  /** Fires push notification asynchronously so delivery failures or latency never block or fail a poll tick. */
  #notify(flight: Flight, status: 'active' | 'landed', delayMinutes: number): void {
    const { notifier, logger } = this.#deps;
    if (!notifier) return;
    const task = notifier
      .notifyStatusChange(flight.status, {
        id: flight.id,
        flightNumber: flight.flightNumber,
        flightDate: flight.flightDate,
        originIata: flight.origin.iata,
        destinationIata: flight.destination.iata,
        divertedToIata: flight.divertedTo?.iata ?? null,
        status,
        delayMinutes,
      })
      .then((res) => {
        if (res?.status === 'failed') this.#notifyErrors += 1;
      })
      .catch(() => {
        this.#notifyErrors += 1;
        logger.warn('tracking_notify_failed', { errors: this.#notifyErrors });
      })
      .finally(() => {
        this.#pending.delete(task);
      });
    this.#pending.add(task);
  }
}

function errorReason(err: unknown): string {
  return err instanceof Error ? err.message.slice(0, 80) : 'error';
}
