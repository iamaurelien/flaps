import type { DatabaseSync } from 'node:sqlite';
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/server';
import { FakeProvider } from '../src/mock/FakeProvider.ts';
import { loadAirports } from '../src/server/airports.ts';
import { createApp } from '../src/server/app.ts';
import { sessionCookieName } from '../src/server/auth/routes.ts';
import { AuthStore } from '../src/server/auth/store.ts';
import type { WebAuthnService } from '../src/server/auth/webauthn.ts';
import { loadConfig } from '../src/server/config.ts';
import { openDatabase } from '../src/server/db/sqlite.ts';
import { FlightRepo } from '../src/server/flights/repo.ts';
import type { Logger } from '../src/server/logger.ts';
import { FakeLookup } from '../src/server/lookup/fake.ts';
import type { FlightLookup } from '../src/server/lookup/types.ts';

export const ORIGIN = 'http://localhost:5173';
export const NOW_MS = Date.UTC(2026, 5, 15, 12, 0, 0);
export const silentLogger: Logger = { debug() {}, info() {}, warn() {}, error() {} };

export function mockWebAuthn(): WebAuthnService {
  let seq = 0;
  return {
    async registrationOptions(user) {
      seq += 1;
      return {
        challenge: `reg-chal-${seq}`,
        rp: { id: 'localhost', name: 'Flaps' },
        user: { id: user.id, name: 'owner', displayName: user.displayName },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
      } as PublicKeyCredentialCreationOptionsJSON;
    },
    async verifyRegistration(response, expectedChallenge) {
      if ((response as unknown as { challenge?: string }).challenge !== expectedChallenge) return null;
      return {
        id: response.id,
        publicKey: new Uint8Array([1, 2, 3, 4]),
        counter: 0,
        transports: ['internal'],
        deviceType: 'multiDevice',
        backedUp: true,
      };
    },
    async authenticationOptions() {
      seq += 1;
      return { challenge: `auth-chal-${seq}`, rpId: 'localhost' } as PublicKeyCredentialRequestOptionsJSON;
    },
    async verifyAuthentication(response, expectedChallenge, passkey) {
      if ((response as unknown as { challenge?: string }).challenge !== expectedChallenge) return null;
      if (response.id !== passkey.id) return null;
      return { credentialId: passkey.id, newCounter: passkey.counter + 1 };
    },
  };
}

export interface TestEnvOverrides {
  cookieSecure?: boolean;
  authRateLimitMax?: number;
  lookupRateLimitMax?: number;
  logger?: Logger;
  dataDir?: string;
  /** Replaces the default FakeLookup (e.g. with `unavailableLookup`). */
  lookup?: FlightLookup;
}

export function buildTestEnv(overrides: TestEnvOverrides = {}) {
  let nowMs = NOW_MS;
  const now = () => nowMs;
  const advance = (ms: number) => {
    nowMs += ms;
  };
  const db = openDatabase(overrides.dataDir ?? ':memory:');
  const store = new AuthStore(db, now);
  const config = loadConfig({
    ORIGIN: overrides.cookieSecure ? 'https://flaps.example' : ORIGIN,
    RP_ID: overrides.cookieSecure ? 'flaps.example' : 'localhost',
    COOKIE_SECURE: overrides.cookieSecure ? 'true' : 'false',
    DATA_DIR: ':memory:',
  });
  const airports = loadAirports();
  const repo = new FlightRepo(db, airports, now);
  const lookup = overrides.lookup ?? new FakeLookup(new FakeProvider({ now: () => new Date(nowMs) }), airports, now);
  const logger = overrides.logger ?? silentLogger;
  const app = createApp({
    config,
    logger,
    store,
    webauthn: mockWebAuthn(),
    repo,
    airports,
    lookup,
    serveStatic: false,
    now,
    ...(overrides.authRateLimitMax !== undefined ? { authRateLimitMax: overrides.authRateLimitMax } : {}),
    ...(overrides.lookupRateLimitMax !== undefined ? { lookupRateLimitMax: overrides.lookupRateLimitMax } : {}),
  });
  return { app, db, store, config, repo, airports, advance, now };
}

/** Inserts a user + passkey directly and returns a valid `name=value` cookie header value. */
export function createSessionCookie(db: DatabaseSync, store: AuthStore): string {
  db.prepare('INSERT INTO users (id, display_name, created_at) VALUES (?, ?, 0)').run('u1', 'Test Pilot');
  db.prepare(
    'INSERT INTO passkeys (id, user_id, public_key, counter, transports, device_type, backed_up, created_at, last_used_at) VALUES (?, ?, ?, 0, ?, ?, 0, 0, NULL)',
  ).run('cred-1', 'u1', new Uint8Array([1, 2, 3]), '[]', 'singleDevice');
  return `${sessionCookieName(false)}=${store.createSession('u1', 'cred-1', 30).cookieValue}`;
}

export function get(path: string, cookie?: string): Request {
  return new Request(`http://localhost${path}`, { headers: cookie ? { cookie } : {} });
}

export function post(path: string, body: unknown, cookie?: string, origin: string | null = ORIGIN): Request {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (cookie) headers.cookie = cookie;
  if (origin) headers.origin = origin;
  return new Request(`http://localhost${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
}

export function del(path: string, cookie?: string, origin: string | null = ORIGIN): Request {
  const headers: Record<string, string> = {};
  if (cookie) headers.cookie = cookie;
  if (origin) headers.origin = origin;
  return new Request(`http://localhost${path}`, { method: 'DELETE', headers });
}

export function extractCookie(res: Response): string {
  const setCookie = res.headers.get('set-cookie');
  if (!setCookie) throw new Error('expected set-cookie header');
  const pair = setCookie.split(';')[0];
  if (!pair) throw new Error('expected cookie key=value');
  return pair;
}
