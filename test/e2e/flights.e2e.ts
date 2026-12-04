import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { chromium } from 'playwright';
import { FakeProvider } from '../../src/mock/FakeProvider.ts';
import { FakeWeather } from '../../src/mock/FakeWeather.ts';
import { seedFakeFlights } from '../../src/mock/seed.ts';
import { loadAirports } from '../../src/server/airports.ts';
import { createApp } from '../../src/server/app.ts';
import { sessionCookieName } from '../../src/server/auth/routes.ts';
import { AuthStore } from '../../src/server/auth/store.ts';
import { SimpleWebAuthnService } from '../../src/server/auth/webauthn.ts';
import { loadConfig } from '../../src/server/config.ts';
import { openDatabase } from '../../src/server/db/sqlite.ts';
import { FlightRepo } from '../../src/server/flights/repo.ts';
import { createLogger } from '../../src/server/logger.ts';
import { FakeLookup } from '../../src/server/lookup/fake.ts';

const NOW_ISO = '2026-06-15T12:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);
const EXPECTED_UPCOMING = ['AF1234', 'LH400', 'UA57', 'AF1680', 'AF6204', 'NZ10', 'LX38'];
const EXPECTED_PAST = ['BA303', 'AA1', 'IB6251', 'SQ322', 'QF9'];

interface TestServer {
  url: string;
  cookieName: string;
  cookieValue: string;
  close: () => Promise<void>;
}

/** `live`: gives AF1234 a provider position observed 2 min ago (fresh) or 15 min ago (stale). */
export async function startTestServer(seed: boolean, options: { live?: 'fresh' | 'stale' } = {}): Promise<TestServer> {
  const dataDir = mkdtempSync(join(tmpdir(), 'flaps-e2e-'));
  const db = openDatabase(dataDir);
  const now = () => NOW_MS;
  const store = new AuthStore(db, now);
  const airports = loadAirports();
  const repo = new FlightRepo(db, airports, now);
  const provider = new FakeProvider({ now: () => new Date(NOW_MS) });
  const lookup = new FakeLookup(provider, airports, now);

  if (seed) {
    await seedFakeFlights(repo, airports, new Date(NOW_MS));
    if (options.live) {
      const position = {
        lat: 52.1,
        lon: -30.4,
        altitudeFt: 36_000,
        groundSpeedKt: 485,
        headingDeg: 282,
        source: 'fake' as const,
      };
      repo.saveLive('fake-af1234', position, NOW_MS - (options.live === 'fresh' ? 2 : 15) * 60_000);
    }
  }

  const userId = randomUUID();
  const credId = randomBytes(16).toString('base64url');
  db.prepare('INSERT INTO users (id, display_name, created_at) VALUES (?, ?, ?)').run(userId, 'Pilote', NOW_MS);
  db.prepare(
    'INSERT INTO passkeys (id, user_id, public_key, counter, transports, device_type, backed_up, created_at, last_used_at) VALUES (?, ?, ?, 0, ?, ?, 0, ?, NULL)',
  ).run(credId, userId, new Uint8Array([1, 2, 3]), '[]', 'singleDevice', NOW_MS);
  const sessionToken = store.createSession(userId, credId, 30).cookieValue;

  let appFetch: (req: Request) => Response | Promise<Response> = () => new Response('starting', { status: 503 });
  const { server, port } = await new Promise<{ server: ReturnType<typeof serve>; port: number }>((resolvePromise) => {
    const srv = serve({ fetch: (req) => appFetch(req), hostname: '127.0.0.1', port: 0 }, (info) => {
      resolvePromise({ server: srv, port: info.port });
    });
  });
  const origin = `http://localhost:${port}`;

  const config = loadConfig({
    HOST: '127.0.0.1',
    PORT: String(port),
    ORIGIN: origin,
    RP_ID: 'localhost',
    COOKIE_SECURE: 'false',
    DATA_DIR: dataDir,
    STATIC_DIR: resolve('dist/web'),
    SERVE_STATIC: 'true',
    FLAPS_PROVIDER: 'fake',
    LOG_LEVEL: 'error',
  });
  const app = createApp({
    config,
    logger: createLogger('error'),
    store,
    webauthn: new SimpleWebAuthnService({ rpId: 'localhost', rpName: 'Flaps', origin }),
    repo,
    airports,
    lookup,
    weather: new FakeWeather(now),
    serveStatic: true,
    now,
  });
  appFetch = app.fetch;

  return {
    url: origin,
    cookieName: sessionCookieName(false),
    cookieValue: sessionToken,
    close: async () => {
      await new Promise<void>((r) => server.close(() => r()));
      store.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

async function assertNoHorizontalOverflow(page: import('playwright').Page, label: string): Promise<void> {
  const { scrollWidth, innerWidth } = await page.evaluate<{ scrollWidth: number; innerWidth: number }>(
    '({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth })',
  );
  assert.ok(scrollWidth <= innerWidth, `${label}: horizontal overflow ${scrollWidth} > ${innerWidth}`);
}

async function main(): Promise<void> {
  const browser = await chromium.launch({
    headless: true,
    args: ['--disable-dev-shm-usage', '--disable-gpu'],
  });

  try {
    // 1. Seeded 12 flights: verify §9 ordering for upcoming & past + statuses + no overflow
    const seeded = await startTestServer(true);
    try {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
      await ctx.addCookies([{ name: seeded.cookieName, value: seeded.cookieValue, url: seeded.url }]);
      const page = await ctx.newPage();

      await page.goto(`${seeded.url}/#/flights`, { waitUntil: 'networkidle' });
      await page.waitForSelector('.flight-list');
      await assertNoHorizontalOverflow(page, 'seeded-upcoming');

      const upcomingNumbers = await page.locator('.flight-list .flight-number').allTextContents();
      assert.deepEqual(upcomingNumbers, EXPECTED_UPCOMING, 'upcoming order matches §9');
      assert.ok((await page.locator('.flight-hero').textContent())?.includes('AF1234'), 'hero shows AF1234');
      assert.ok((await page.locator('#main-content').textContent())?.includes('Annulé'), 'cancelled badge shown');

      await page.getByRole('button', { name: /Passés \(5\)/ }).click();
      await page.waitForSelector('.flight-list');
      await assertNoHorizontalOverflow(page, 'seeded-past');

      const pastNumbers = await page.locator('.flight-list .flight-number').allTextContents();
      assert.deepEqual(pastNumbers, EXPECTED_PAST, 'past order matches §9');
      assert.ok((await page.locator('#main-content').textContent())?.includes('Dérouté → BOS'), 'diverted badge shown');
      await ctx.close();
      process.stdout.write('PASS e2e: seeded upcoming/past order & statuses (390x844)\n');
    } finally {
      await seeded.close();
    }

    // 2. Empty state + lookup error + end-to-end add AF1234 on fake + persistence across reload
    const empty = await startTestServer(false);
    try {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
      await ctx.addCookies([{ name: empty.cookieName, value: empty.cookieValue, url: empty.url }]);
      const page = await ctx.newPage();

      await page.goto(`${empty.url}/#/flights`, { waitUntil: 'networkidle' });
      await page.waitForSelector('.empty-state');
      assert.ok((await page.locator('.empty-state').textContent())?.includes('Aucun vol à venir'));
      await assertNoHorizontalOverflow(page, 'empty-state');

      // Navigate to Add Flight
      await page.getByRole('link', { name: 'Ajouter un vol' }).click();
      await page.waitForSelector('#flightNumber');
      await assertNoHorizontalOverflow(page, 'add-flight');

      // Lookup error on unknown flight
      await page.fill('#flightNumber', 'ZZ999');
      await page.getByRole('button', { name: 'Rechercher l’itinéraire' }).click();
      await page.waitForSelector('.lookup-status');
      assert.ok((await page.locator('.lookup-status').textContent())?.includes('Vol introuvable'));

      // Lookup AF1234 on fake provider
      await page.fill('#flightNumber', 'af 1234');
      await page.fill('#date', '2026-06-15');
      await page.getByRole('button', { name: 'Rechercher l’itinéraire' }).click();
      await page.waitForSelector('.lookup-status--ok');
      assert.equal(await page.inputValue('#origin'), 'CDG');
      assert.equal(await page.inputValue('#destination'), 'JFK');

      await page.fill('#departureTime', '11:00');
      await page.fill('#arrivalTime', '13:00');
      await page.waitForSelector('.flight-preview');
      const previewText = await page.locator('.flight-preview').textContent();
      assert.ok(previewText?.includes('8 h 00'), `expected duration in preview, got: ${previewText}`);
      assert.ok(
        previewText?.includes('5 834 km') || previewText?.includes('5 834 km'),
        `expected km in preview, got: ${previewText}`,
      );

      // Submit and verify redirect + announcement + persistence after reload
      await page.getByRole('button', { name: 'Enregistrer le vol' }).click();
      await page.waitForSelector('.notice-success');
      assert.ok((await page.locator('.notice-success').textContent())?.includes('Vol AF1234 ajouté'));
      assert.deepEqual(await page.locator('.flight-list .flight-number').allTextContents(), ['AF1234']);

      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForSelector('.flight-list');
      assert.deepEqual(await page.locator('.flight-list .flight-number').allTextContents(), ['AF1234']);

      await ctx.close();
      process.stdout.write('PASS e2e: empty state, lookup error, add AF1234 & persistence (390x844)\n');
    } finally {
      await empty.close();
    }
  } finally {
    await browser.close();
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  await main();
}
