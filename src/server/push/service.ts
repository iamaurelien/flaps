import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Locale } from '../../shared/i18n/index.ts';
import {
  buildIdempotencyKey,
  buildPushPayload,
  detectFlightTransition,
  type PushFlightSnapshot,
  type PushTransition,
} from '../../shared/push.ts';
import type { FlightStatus } from '../../shared/types.ts';
import type { Logger } from '../logger.ts';
import { safeFetch } from '../net/allowlist.ts';
import { encryptPushPayload, signVapidHeader, type VapidConfig } from './vapid.ts';

export interface PushSubscriptionInput {
  endpoint: string;
  p256dh: string;
  auth: string;
  locale?: Locale;
}
export interface PushSubscriptionRecord extends PushSubscriptionInput {
  id: string;
  locale: Locale;
  createdAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
}
export type PushTransportRequest = { endpoint: string; headers: Record<string, string>; body: Uint8Array<ArrayBuffer> };
export type PushTransport = (request: PushTransportRequest) => Promise<{ status: number }>;
export type PushNotifyResult = {
  status: 'sent' | 'failed' | 'duplicate' | 'no_subscriptions' | 'unconfigured';
  sent: number;
  revoked: number;
  failed: number;
};
export interface FlightTransitionNotifier {
  notifyTransition(flight: PushFlightSnapshot, transition: PushTransition): Promise<PushNotifyResult>;
  notifyStatusChange(prev: FlightStatus | null, flight: PushFlightSnapshot): Promise<PushNotifyResult | null>;
}

const SUB_COLS =
  'id, endpoint, p256dh, auth, locale, created_at AS createdAt, last_used_at AS lastUsedAt, revoked_at AS revokedAt';
const INSERT_SUB =
  'INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, locale, created_at, last_used_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)';
const INSERT_DEL =
  'INSERT OR IGNORE INTO push_deliveries (idempotency_key, flight_id, transition, flight_date, sent_at, delivered_count) VALUES (?, ?, ?, ?, ?, 0)';
const ENC = new TextEncoder();
const empty = (status: PushNotifyResult['status']): PushNotifyResult => ({ status, sent: 0, revoked: 0, failed: 0 });

export class PushStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;

  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.#db = db;
    this.#now = now;
  }

  upsertSubscription(input: PushSubscriptionInput): PushSubscriptionRecord {
    const row = this.#db.prepare(`SELECT ${SUB_COLS} FROM push_subscriptions WHERE endpoint = ?`).get(input.endpoint) as
      | PushSubscriptionRecord
      | undefined;
    if (row) {
      const locale: Locale = input.locale ?? row.locale;
      this.#db
        .prepare('UPDATE push_subscriptions SET p256dh = ?, auth = ?, locale = ?, revoked_at = NULL WHERE id = ?')
        .run(input.p256dh, input.auth, locale, row.id);
      return { ...row, p256dh: input.p256dh, auth: input.auth, locale, revokedAt: null };
    }
    const [id, createdAt, locale] = [randomUUID(), this.#now(), input.locale ?? ('fr' as const)];
    this.#db.prepare(INSERT_SUB).run(id, input.endpoint, input.p256dh, input.auth, locale, createdAt);
    return { id, ...input, locale, createdAt, lastUsedAt: null, revokedAt: null };
  }

  listActive = (): PushSubscriptionRecord[] =>
    this.#db
      .prepare(`SELECT ${SUB_COLS} FROM push_subscriptions WHERE revoked_at IS NULL ORDER BY created_at ASC, id ASC`)
      .all() as unknown as PushSubscriptionRecord[];
  countActive = (): number =>
    (this.#db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions WHERE revoked_at IS NULL').get() as { n: number })
      .n;
  markUsed = (id: string): void => {
    this.#db.prepare('UPDATE push_subscriptions SET last_used_at = ? WHERE id = ?').run(this.#now(), id);
  };
  #revoke = (col: 'id' | 'endpoint', val: string): boolean =>
    this.#db
      .prepare(`UPDATE push_subscriptions SET revoked_at = ? WHERE ${col} = ? AND revoked_at IS NULL`)
      .run(this.#now(), val).changes === 1;
  revokeById = (id: string): boolean => this.#revoke('id', id);
  revokeByEndpoint = (endpoint: string): boolean => this.#revoke('endpoint', endpoint);
  claimDelivery = (key: string, flightId: string, transition: PushTransition, flightDate: string): boolean =>
    this.#db.prepare(INSERT_DEL).run(key, flightId, transition, flightDate, this.#now()).changes === 1;
  updateDeliveryCount = (key: string, count: number): void => {
    this.#db.prepare('UPDATE push_deliveries SET delivered_count = ? WHERE idempotency_key = ?').run(count, key);
  };
}

export const createHttpPushTransport = (): PushTransport => async (req) => ({
  status: (
    await safeFetch(req.endpoint, {
      method: 'POST',
      headers: req.headers,
      body: req.body,
      signal: AbortSignal.timeout(10_000),
    })
  ).status,
});

export class PushService implements FlightTransitionNotifier {
  readonly store: PushStore;
  readonly #vapid: VapidConfig | null;
  readonly #origin: string;
  readonly #transport: PushTransport;
  readonly #now: () => number;
  readonly #logger: Logger | undefined;

  constructor(deps: {
    store: PushStore;
    vapid: VapidConfig | null;
    origin: string;
    transport?: PushTransport;
    now?: () => number;
    logger?: Logger;
  }) {
    ({ store: this.store } = deps);
    this.#vapid = deps.vapid;
    this.#origin = deps.origin;
    this.#transport = deps.transport ?? createHttpPushTransport();
    this.#now = deps.now ?? Date.now;
    this.#logger = deps.logger;
  }

  isConfigured = (): boolean => this.#vapid !== null;
  publicKey = (): string | null => this.#vapid?.publicKey ?? null;

  async notifyStatusChange(prev: FlightStatus | null, flight: PushFlightSnapshot): Promise<PushNotifyResult | null> {
    const t = detectFlightTransition(prev, flight.status);
    return t ? this.notifyTransition(flight, t) : null;
  }

  async notifyTransition(flight: PushFlightSnapshot, transition: PushTransition): Promise<PushNotifyResult> {
    if (!this.#vapid) return empty('unconfigured');
    const subs = this.store.listActive();
    if (subs.length === 0) return empty('no_subscriptions');
    const key = buildIdempotencyKey(flight.id, transition, flight.flightDate);
    if (!this.store.claimDelivery(key, flight.id, transition, flight.flightDate)) return empty('duplicate');

    const plaintexts = new Map<Locale, Uint8Array>();
    const plaintextFor = (locale: Locale): Uint8Array => {
      let buf = plaintexts.get(locale);
      if (!buf) {
        buf = ENC.encode(JSON.stringify(buildPushPayload(flight, transition, this.#origin, locale)));
        plaintexts.set(locale, buf);
      }
      return buf;
    };
    const nowMs = this.#now();
    let [sent, revoked, failed] = [0, 0, 0];

    for (const sub of subs) {
      try {
        const { status } = await this.#transport({
          endpoint: sub.endpoint,
          headers: {
            Authorization: signVapidHeader(sub.endpoint, this.#vapid, nowMs),
            'Content-Encoding': 'aes128gcm',
            'Content-Type': 'application/octet-stream',
            TTL: '3600',
            Urgency: 'high',
          },
          body: encryptPushPayload(plaintextFor(sub.locale), sub.p256dh, sub.auth),
        });
        if (status >= 200 && status < 300) {
          sent += 1;
          this.store.markUsed(sub.id);
        } else if (status === 404 || status === 410) {
          revoked += 1;
          this.store.revokeById(sub.id);
          this.#logger?.info('push_subscription_revoked', { subscriptionId: sub.id, status });
        } else {
          failed += 1;
          this.#logger?.warn('push_delivery_failed', { subscriptionId: sub.id, status });
        }
      } catch (err) {
        failed += 1;
        this.#logger?.warn('push_delivery_error', {
          subscriptionId: sub.id,
          error: err instanceof Error ? err.name : 'unknown',
        });
      }
    }

    this.store.updateDeliveryCount(key, sent);
    return { status: sent > 0 ? 'sent' : 'failed', sent, revoked, failed };
  }
}
