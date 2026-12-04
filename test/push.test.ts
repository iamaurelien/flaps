import { execFileSync } from 'node:child_process';
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigError, loadConfig } from '../src/server/config.ts';
import type { Logger } from '../src/server/logger.ts';
import { PushService, PushStore, type PushTransportRequest } from '../src/server/push/service.ts';
import { encryptPushPayload, generateVapidKeys, signVapidHeader, type VapidConfig } from '../src/server/push/vapid.ts';
import { createRuntime } from '../src/server/runtime.ts';
import type { DeclarativePushPayload, PushFlightSnapshot } from '../src/shared/push.ts';
import { buildTestEnv, createSessionCookie, del, get, NOW_MS, ORIGIN, post, silentLogger } from './helpers.ts';

afterEach(() => vi.unstubAllGlobals());

function makeSubscriber(endpoint = 'https://web.push.apple.com/QHx-test-sub-1') {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const p256dh = ecdh.getPublicKey().toString('base64url');
  const auth = randomBytes(16).toString('base64url');
  return { endpoint, p256dh, auth, ecdh };
}

function makeVapidConfig(): VapidConfig {
  const keys = generateVapidKeys();
  return { ...keys, subject: 'https://flaps.example' };
}

/** RFC 8291 + RFC 8188 aes128gcm decryptor used exclusively to prove ciphertext interoperability in tests. */
function decryptAes128Gcm(
  encrypted: Uint8Array,
  subscriber: ReturnType<typeof makeSubscriber>,
): DeclarativePushPayload {
  const buf = Buffer.from(encrypted);
  const salt = buf.subarray(0, 16);
  const idLen = buf.readUInt8(20);
  const asPublic = buf.subarray(21, 21 + idLen);
  const body = buf.subarray(21 + idLen);
  const ciphertext = body.subarray(0, body.length - 16);
  const tag = body.subarray(body.length - 16);

  const uaPublic = Buffer.from(subscriber.p256dh, 'base64url');
  const authSecret = Buffer.from(subscriber.auth, 'base64url');
  const ecdhSecret = subscriber.ecdh.computeSecret(asPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));

  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(tag);
  const padded = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  let end = padded.length - 1;
  while (end >= 0 && padded[end] === 0) end -= 1;
  expect(padded[end]).toBe(0x02);
  return JSON.parse(padded.subarray(0, end).toString('utf8')) as DeclarativePushPayload;
}

const SAMPLE_FLIGHT: PushFlightSnapshot = {
  id: '11111111-2222-3333-4444-555555555555',
  flightNumber: 'AF1234',
  flightDate: '2026-06-15',
  originIata: 'CDG',
  destinationIata: 'JFK',
  divertedToIata: null,
  status: 'active',
  delayMinutes: 25,
};

describe('VAPID config, CLI keygen, JWT signing and aes128gcm encryption', () => {
  it('generates valid VAPID keys accepted by loadConfig and rejects partial or mismatched config', () => {
    const vapid = makeVapidConfig();
    const cfg = loadConfig({
      FLAPS_VAPID_PUBLIC_KEY: vapid.publicKey,
      FLAPS_VAPID_PRIVATE_KEY: vapid.privateKey,
      FLAPS_VAPID_SUBJECT: vapid.subject,
    });
    expect(cfg.vapid).toEqual(vapid);

    expect(() => loadConfig({ FLAPS_VAPID_PUBLIC_KEY: vapid.publicKey })).toThrow(ConfigError);

    const other = makeVapidConfig();
    expect(() =>
      loadConfig({
        FLAPS_VAPID_PUBLIC_KEY: vapid.publicKey,
        FLAPS_VAPID_PRIVATE_KEY: other.privateKey,
        FLAPS_VAPID_SUBJECT: 'mailto:pilot@example.com',
      }),
    ).toThrow(ConfigError);

    expect(() =>
      loadConfig({
        FLAPS_VAPID_PUBLIC_KEY: vapid.publicKey,
        FLAPS_VAPID_PRIVATE_KEY: vapid.privateKey,
        FLAPS_VAPID_SUBJECT: 'http://insecure.example',
      }),
    ).toThrow(ConfigError);
  });

  it('signs a verifiable ES256 VAPID JWT and round-trips aes128gcm encryption', () => {
    const vapid = makeVapidConfig();
    const sub = makeSubscriber();
    const header = signVapidHeader(sub.endpoint, vapid, NOW_MS);
    const match = /^vapid t=([^,]+), k=([A-Za-z0-9_-]+)$/.exec(header);
    expect(match).not.toBeNull();
    const jwt = match?.[1] ?? '';
    expect(match?.[2]).toBe(vapid.publicKey);

    const [h64, p64, s64] = jwt.split('.');
    expect(JSON.parse(Buffer.from(h64 ?? '', 'base64url').toString('utf8'))).toEqual({ typ: 'JWT', alg: 'ES256' });
    expect(JSON.parse(Buffer.from(p64 ?? '', 'base64url').toString('utf8'))).toEqual({
      aud: 'https://web.push.apple.com',
      exp: Math.floor(NOW_MS / 1000) + 12 * 3600,
      sub: vapid.subject,
    });

    const pubBytes = Buffer.from(vapid.publicKey, 'base64url');
    const pubKey = createPublicKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: pubBytes.subarray(1, 33).toString('base64url'),
        y: pubBytes.subarray(33, 65).toString('base64url'),
      },
      format: 'jwk',
    });
    const ok = verify(
      'sha256',
      Buffer.from(`${h64}.${p64}`),
      { key: pubKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(s64 ?? '', 'base64url'),
    );
    expect(ok).toBe(true);

    const payload: DeclarativePushPayload = {
      web_push: 8030,
      notification: {
        title: 'AF1234 · CDG → JFK',
        body: 'Décollage confirmé',
        navigate: 'https://flaps.example/#/flights/11111111-2222-3333-4444-555555555555',
        lang: 'fr',
        tag: 'flaps:1:takeoff',
        icon: 'https://flaps.example/icons/icon-192.png',
        mutable: false,
      },
    };
    const encrypted = encryptPushPayload(new TextEncoder().encode(JSON.stringify(payload)), sub.p256dh, sub.auth);
    expect(decryptAes128Gcm(encrypted, sub)).toEqual(payload);
  });

  it('generates valid env lines from the CLI generate-vapid command', () => {
    const stdout = execFileSync(process.execPath, ['src/server/cli.ts', 'generate-vapid'], { encoding: 'utf8' });
    const pub = /^FLAPS_VAPID_PUBLIC_KEY=(.+)$/m.exec(stdout)?.[1]?.trim();
    const priv = /^FLAPS_VAPID_PRIVATE_KEY=(.+)$/m.exec(stdout)?.[1]?.trim();
    expect(pub).toBeTruthy();
    expect(priv).toBeTruthy();
    expect(() =>
      loadConfig({
        FLAPS_VAPID_PUBLIC_KEY: pub,
        FLAPS_VAPID_PRIVATE_KEY: priv,
        FLAPS_VAPID_SUBJECT: 'https://flaps.example',
      }),
    ).not.toThrow();
  });
});

describe('push subscription API', () => {
  it('requires authentication on all push endpoints', async () => {
    const { app } = buildTestEnv({ vapid: makeVapidConfig() });
    expect((await app.request(get('/api/push/status'))).status).toBe(401);
    expect((await app.request(post('/api/push/subscriptions', {}))).status).toBe(401);
    expect((await app.request(post('/api/push/unsubscribe', {}))).status).toBe(401);
    expect((await app.request(del('/api/push/subscriptions/11111111-2222-3333-4444-555555555555'))).status).toBe(401);
  });

  it('reports unconfigured state and refuses subscription when VAPID is absent', async () => {
    const { app, db, store } = buildTestEnv();
    const cookie = createSessionCookie(db, store);
    const statusRes = await app.request(get('/api/push/status', cookie));
    expect(statusRes.status).toBe(200);
    expect(await statusRes.json()).toEqual({ configured: false, publicKey: null, activeSubscriptions: 0 });

    const sub = makeSubscriber();
    const subRes = await app.request(
      post('/api/push/subscriptions', { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, cookie),
    );
    expect(subRes.status).toBe(503);
  });

  it('validates endpoints against the push host allowlist and manages subscription lifecycle', async () => {
    const vapid = makeVapidConfig();
    const { app, db, store } = buildTestEnv({ vapid });
    const cookie = createSessionCookie(db, store);
    const sub = makeSubscriber('https://fcm.googleapis.com/fcm/send/token-1');

    // Reject unlisted hosts (SSRF) and malformed keys
    for (const badEndpoint of [
      'http://web.push.apple.com/insecure',
      'https://evil.example/push',
      'https://api.adsbdb.com/v0/callsign/AF1234',
      'https://127.0.0.1/internal',
    ]) {
      const res = await app.request(
        post(
          '/api/push/subscriptions',
          { endpoint: badEndpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          cookie,
        ),
      );
      expect(res.status).toBe(400);
    }

    const badKeys = await app.request(
      post('/api/push/subscriptions', { endpoint: sub.endpoint, keys: { p256dh: 'short', auth: 'bad' } }, cookie),
    );
    expect(badKeys.status).toBe(400);

    // Register subscription
    const createRes = await app.request(
      post('/api/push/subscriptions', { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, cookie),
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: string; createdAt: number };

    const statusRes = await app.request(get('/api/push/status', cookie));
    expect(await statusRes.json()).toEqual({
      configured: true,
      publicKey: vapid.publicKey,
      activeSubscriptions: 1,
    });

    // Unsubscribe by endpoint
    const unsubRes = await app.request(post('/api/push/unsubscribe', { endpoint: sub.endpoint }, cookie));
    expect(unsubRes.status).toBe(200);
    expect(await unsubRes.json()).toEqual({ revoked: true });
    expect(
      ((await (await app.request(get('/api/push/status', cookie))).json()) as { activeSubscriptions: number })
        .activeSubscriptions,
    ).toBe(0);

    // Re-register reactivates the endpoint, then DELETE by id revokes it
    const reactivate = await app.request(
      post('/api/push/subscriptions', { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, cookie),
    );
    expect(reactivate.status).toBe(201);
    expect(((await reactivate.json()) as { id: string }).id).toBe(created.id);

    const delRes = await app.request(del(`/api/push/subscriptions/${created.id}`, cookie));
    expect(delRes.status).toBe(204);
    expect((await app.request(del(`/api/push/subscriptions/${created.id}`, cookie))).status).toBe(404);
  });

  it('rejects unsupported locale with 400, persists es/fr via upsert, and delivers localized encrypted payloads', async () => {
    const vapid = makeVapidConfig();
    const sent: PushTransportRequest[] = [];
    const { app, db, store, push, pushStore } = buildTestEnv({
      vapid,
      pushTransport: async (req) => {
        sent.push(req);
        return { status: 201 };
      },
    });
    const cookie = createSessionCookie(db, store);
    const subEs = makeSubscriber('https://web.push.apple.com/locale-es-device');
    const subFr = makeSubscriber('https://fcm.googleapis.com/fcm/send/locale-fr-device');

    for (const badLocale of ['de', 'en', '', 123]) {
      const res = await app.request(
        post(
          '/api/push/subscriptions',
          { endpoint: subEs.endpoint, keys: { p256dh: subEs.p256dh, auth: subEs.auth }, locale: badLocale },
          cookie,
        ),
      );
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_input', fields: { locale: 'invalid' } });
    }

    // Subscribe one Spanish device and one French device through the HTTP route
    const resEs = await app.request(
      post(
        '/api/push/subscriptions',
        { endpoint: subEs.endpoint, keys: { p256dh: subEs.p256dh, auth: subEs.auth }, locale: 'es' },
        cookie,
      ),
    );
    expect(resEs.status).toBe(201);
    const resFr = await app.request(
      post(
        '/api/push/subscriptions',
        { endpoint: subFr.endpoint, keys: { p256dh: subFr.p256dh, auth: subFr.auth }, locale: 'fr' },
        cookie,
      ),
    );
    expect(resFr.status).toBe(201);

    // Takeoff transition: each device receives a ciphertext in its own stored locale
    const takeoffRes = await push.notifyStatusChange('scheduled', SAMPLE_FLIGHT);
    expect(takeoffRes).toEqual({ status: 'sent', sent: 2, revoked: 0, failed: 0 });
    expect(sent).toHaveLength(2);
    const reqFor = (slice: PushTransportRequest[], endpoint: string) => {
      const req = slice.find((r) => r.endpoint === endpoint);
      if (!req) throw new Error(`missing delivery for ${endpoint}`);
      return req;
    };
    const esTakeoff = decryptAes128Gcm(reqFor(sent, subEs.endpoint).body, subEs);
    const frTakeoff = decryptAes128Gcm(reqFor(sent, subFr.endpoint).body, subFr);
    expect(esTakeoff.notification.lang).toBe('es');
    expect(esTakeoff.notification.title).toBe('AF1234 · CDG → JFK');
    expect(esTakeoff.notification.body).toBe('Despegue confirmado · Retraso +25 min');
    expect(frTakeoff.notification.lang).toBe('fr');
    expect(frTakeoff.notification.body).toBe('Décollage confirmé · Retard +25 min');

    // Upsert the same endpoint with locale: 'fr' updates the stored locale in place
    const updateRes = await app.request(
      post(
        '/api/push/subscriptions',
        { endpoint: subEs.endpoint, keys: { p256dh: subEs.p256dh, auth: subEs.auth }, locale: 'fr' },
        cookie,
      ),
    );
    expect(updateRes.status).toBe(201);
    expect(pushStore.listActive().find((s) => s.endpoint === subEs.endpoint)?.locale).toBe('fr');

    const landingRes = await push.notifyStatusChange('active', { ...SAMPLE_FLIGHT, status: 'landed', delayMinutes: 0 });
    expect(landingRes).toEqual({ status: 'sent', sent: 2, revoked: 0, failed: 0 });
    const updatedLanding = decryptAes128Gcm(reqFor(sent.slice(2), subEs.endpoint).body, subEs);
    expect(updatedLanding.notification.lang).toBe('fr');
    expect(updatedLanding.notification.body).toBe('Atterri à JFK');
  });
});

describe('push notification delivery, idempotency, revocation and privacy', () => {
  it('delivers encrypted Declarative Web Push once per transition, never leaks PNR, and never calls global fetch', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const vapid = makeVapidConfig();
    const sent: PushTransportRequest[] = [];
    const { push, pushStore } = buildTestEnv({
      vapid,
      pushTransport: async (req) => {
        sent.push(req);
        return { status: 201 };
      },
    });

    const sub = makeSubscriber();
    pushStore.upsertSubscription({ endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth });

    const taintedFlight = {
      ...SAMPLE_FLIGHT,
      pnr: 'PNR99X',
      seat: '2F',
    } as PushFlightSnapshot;

    // First takeoff notification sends once
    const first = await push.notifyStatusChange('scheduled', taintedFlight);
    expect(first).toEqual({ status: 'sent', sent: 1, revoked: 0, failed: 0 });
    expect(sent).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();

    const firstReq = sent[0];
    expect(firstReq?.headers['Content-Encoding']).toBe('aes128gcm');
    expect(firstReq?.headers.Authorization).toMatch(/^vapid t=.*, k=/);
    const decrypted = decryptAes128Gcm(firstReq?.body ?? new Uint8Array(), sub);
    expect(decrypted.web_push).toBe(8030);
    expect(decrypted.notification.navigate).toBe(`http://localhost:5173/#/flights/${SAMPLE_FLIGHT.id}`);
    expect(decrypted.notification.title).toBe('AF1234 · CDG → JFK');
    expect(decrypted.notification.body).toBe('Décollage confirmé · Retard +25 min');
    expect(JSON.stringify(decrypted)).not.toContain('PNR99X');
    expect(JSON.stringify(decrypted)).not.toContain('2F');
    expect(pushStore.listActive()[0]?.lastUsedAt).toBe(NOW_MS);

    // Replaying the exact same transition produces NO second notification
    const replay = await push.notifyStatusChange('scheduled', taintedFlight);
    expect(replay).toEqual({ status: 'duplicate', sent: 0, revoked: 0, failed: 0 });
    expect(sent).toHaveLength(1);

    // Landing transition sends once, then deduplicates on replay
    const landedFlight: PushFlightSnapshot = { ...SAMPLE_FLIGHT, status: 'landed', delayMinutes: 0 };
    const landing = await push.notifyStatusChange('active', landedFlight);
    expect(landing).toEqual({ status: 'sent', sent: 1, revoked: 0, failed: 0 });
    expect(sent).toHaveLength(2);
    const landedPayload = decryptAes128Gcm(sent[1]?.body ?? new Uint8Array(), sub);
    expect(landedPayload.web_push).toBe(8030);
    expect(landedPayload.notification.body).toBe('Atterri à JFK');

    const landingReplay = await push.notifyTransition(landedFlight, 'landing');
    expect(landingReplay).toEqual({ status: 'duplicate', sent: 0, revoked: 0, failed: 0 });
    expect(sent).toHaveLength(2);
  });

  it('revokes subscriptions on 404/410, never retries revoked subscriptions, and never logs secrets', async () => {
    const vapid = makeVapidConfig();
    const logEntries: string[] = [];
    const logger: Logger = {
      debug: (msg, fields) => logEntries.push(JSON.stringify({ msg, fields })),
      info: (msg, fields) => logEntries.push(JSON.stringify({ msg, fields })),
      warn: (msg, fields) => logEntries.push(JSON.stringify({ msg, fields })),
      error: (msg, fields) => logEntries.push(JSON.stringify({ msg, fields })),
    };

    const sub410 = makeSubscriber('https://web.push.apple.com/gone-device');
    const sub404 = makeSubscriber('https://updates.push.services.mozilla.com/missing-device');
    const calls: string[] = [];

    const { push, pushStore } = buildTestEnv({
      vapid,
      logger,
      pushTransport: async (req) => {
        calls.push(req.endpoint);
        if (req.endpoint === sub410.endpoint) return { status: 410 };
        if (req.endpoint === sub404.endpoint) return { status: 404 };
        return { status: 201 };
      },
    });

    pushStore.upsertSubscription({ endpoint: sub410.endpoint, p256dh: sub410.p256dh, auth: sub410.auth });
    pushStore.upsertSubscription({ endpoint: sub404.endpoint, p256dh: sub404.p256dh, auth: sub404.auth });

    const res1 = await push.notifyTransition(SAMPLE_FLIGHT, 'takeoff');
    expect(res1).toEqual({ status: 'failed', sent: 0, revoked: 2, failed: 0 });
    expect(pushStore.countActive()).toBe(0);
    expect(calls).toHaveLength(2);

    // Subsequent landing transition never calls transport for revoked subscriptions
    const res2 = await push.notifyTransition({ ...SAMPLE_FLIGHT, status: 'landed' }, 'landing');
    expect(res2).toEqual({ status: 'no_subscriptions', sent: 0, revoked: 0, failed: 0 });
    expect(calls).toHaveLength(2);

    // Logs must never contain VAPID private key, subscriber keys or endpoint tokens
    const allLogs = logEntries.join('\n');
    expect(allLogs).not.toContain(vapid.privateKey);
    expect(allLogs).not.toContain(sub410.endpoint);
    expect(allLogs).not.toContain(sub410.p256dh);
    expect(allLogs).not.toContain(sub410.auth);
  });

  it('returns status failed when no subscription succeeds and never leaks endpoint URLs from thrown errors', async () => {
    const vapid = makeVapidConfig();
    const logEntries: string[] = [];
    const logger: Logger = {
      debug: (msg, fields) => logEntries.push(JSON.stringify({ msg, fields })),
      info: (msg, fields) => logEntries.push(JSON.stringify({ msg, fields })),
      warn: (msg, fields) => logEntries.push(JSON.stringify({ msg, fields })),
      error: (msg, fields) => logEntries.push(JSON.stringify({ msg, fields })),
    };
    const sub500 = makeSubscriber('https://fcm.googleapis.com/fcm/send/server-error-token');
    const subThrow = makeSubscriber('https://web.push.apple.com/secret-throw-token');
    const { push, pushStore } = buildTestEnv({
      vapid,
      logger,
      pushTransport: async (req) => {
        if (req.endpoint === subThrow.endpoint) throw new TypeError(`fetch failed for ${req.endpoint}`);
        return { status: 500 };
      },
    });
    pushStore.upsertSubscription({ endpoint: sub500.endpoint, p256dh: sub500.p256dh, auth: sub500.auth });
    pushStore.upsertSubscription({ endpoint: subThrow.endpoint, p256dh: subThrow.p256dh, auth: subThrow.auth });

    const res = await push.notifyTransition(SAMPLE_FLIGHT, 'takeoff');
    expect(res).toEqual({ status: 'failed', sent: 0, revoked: 0, failed: 2 });
    expect(logEntries.join('\n')).not.toContain('secret-throw-token');

    // At-most-once: a subsequent replay does not re-deliver
    expect(await push.notifyTransition(SAMPLE_FLIGHT, 'takeoff')).toEqual({
      status: 'duplicate',
      sent: 0,
      revoked: 0,
      failed: 0,
    });
  });

  it('preserves idempotency across restarts (new PushStore and PushService on the same database)', async () => {
    const vapid = makeVapidConfig();
    const sub = makeSubscriber();
    const sent: PushTransportRequest[] = [];
    const transport = async (req: PushTransportRequest) => {
      sent.push(req);
      return { status: 201 };
    };
    const { db, push, pushStore, now } = buildTestEnv({ vapid, pushTransport: transport });
    pushStore.upsertSubscription({ endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth });

    expect(await push.notifyStatusChange('scheduled', SAMPLE_FLIGHT)).toEqual({
      status: 'sent',
      sent: 1,
      revoked: 0,
      failed: 0,
    });
    expect(sent).toHaveLength(1);

    // Simulate process restart: fresh PushStore + PushService bound to the same SQLite database
    const restarted = new PushService({
      store: new PushStore(db, now),
      vapid,
      origin: ORIGIN,
      transport,
      now,
      logger: silentLogger,
    });
    expect(await restarted.notifyStatusChange('scheduled', SAMPLE_FLIGHT)).toEqual({
      status: 'duplicate',
      sent: 0,
      revoked: 0,
      failed: 0,
    });
    expect(sent).toHaveLength(1);
  });

  it('triggers exactly two transitions (takeoff then landing) from Tracker on FakeProvider without network', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const vapid = makeVapidConfig();
    const sub = makeSubscriber();
    const sent: PushTransportRequest[] = [];
    const env = buildTestEnv({
      vapid,
      pushTransport: async (req) => {
        sent.push(req);
        return { status: 201 };
      },
    });
    env.pushStore.upsertSubscription({ endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth });

    const origin = env.airports.get('CDG');
    const destination = env.airports.get('JFK');
    if (!origin || !destination) throw new Error('missing airports');
    const schedDep = NOW_MS + 30 * 60_000;
    const schedArr = schedDep + 8 * 3600_000;
    const flight = env.repo.insert({
      flightNumber: 'AF1234',
      airlineIata: 'AF',
      airlineName: 'Air France',
      flightDate: '2026-06-15',
      origin,
      destination,
      divertedTo: null,
      schedDep,
      schedArr,
      actualDep: null,
      actualArr: null,
      delayMin: 0,
      status: 'scheduled',
      source: 'manual',
      tripId: null,
      arrivalDayOffset: undefined,
    });
    if (!flight) throw new Error('insert failed');

    const { tracker } = createRuntime({
      provider: 'fake',
      db: env.db,
      airports: env.airports,
      repo: env.repo,
      logger: silentLogger,
      now: env.now,
      notifier: env.push,
    });

    for (let i = 0; i < 65; i += 1) {
      env.advance(10 * 60_000);
      await tracker.tick();
    }
    await tracker.flushNotifications();

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(tracker.notificationErrors).toBe(0);
    expect(sent).toHaveLength(2);
    const takeoff = decryptAes128Gcm(sent[0]?.body ?? new Uint8Array(), sub);
    const landing = decryptAes128Gcm(sent[1]?.body ?? new Uint8Array(), sub);
    expect(takeoff.web_push).toBe(8030);
    expect(takeoff.notification.navigate).toBe(`${ORIGIN}/#/flights/${flight.id}`);
    expect(takeoff.notification.body).toContain('Décollage confirmé');
    expect(landing.web_push).toBe(8030);
    expect(landing.notification.body).toContain('Atterri à JFK');
  });

  it('never fails or blocks a Tracker tick when the push notifier rejects', async () => {
    const env = buildTestEnv();
    const origin = env.airports.get('CDG');
    const destination = env.airports.get('JFK');
    if (!origin || !destination) throw new Error('missing airports');
    const schedDep = NOW_MS + 30 * 60_000;
    env.repo.insert({
      flightNumber: 'AF1234',
      airlineIata: 'AF',
      airlineName: 'Air France',
      flightDate: '2026-06-15',
      origin,
      destination,
      divertedTo: null,
      schedDep,
      schedArr: schedDep + 8 * 3600_000,
      actualDep: null,
      actualArr: null,
      delayMin: 0,
      status: 'scheduled',
      source: 'manual',
      tripId: null,
      arrivalDayOffset: undefined,
    });

    const { tracker } = createRuntime({
      provider: 'fake',
      db: env.db,
      airports: env.airports,
      repo: env.repo,
      logger: silentLogger,
      now: env.now,
      notifier: {
        notifyTransition: async () => {
          throw new Error('push_boom');
        },
        notifyStatusChange: async () => {
          throw new Error('push_boom');
        },
      },
    });

    env.advance(70 * 60_000);
    await expect(tracker.tick()).resolves.toBeGreaterThan(0);
    await tracker.flushNotifications();
    expect(tracker.notificationErrors).toBe(1);
    expect(env.repo.list()[0]?.status).toBe('active');
  });
});
