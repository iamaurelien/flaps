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
// IATA BCBP: AF 0834 CDG→JFK, day 166 (15 June when the clock is pinned to NOW), seat 012A, one leg.
const BCBP_AF = 'M1DUPONT/JEAN MR      EABC123 CDGJFKAF 0834 166Y012A0042 100';
// Fake Shape Detection API whose camera access is refused: the manual paste must remain the normal path.
const FAKE_CAMERA_DENIED = `
  class FakeDetector { async detect() { return []; } }
  window.BarcodeDetector = FakeDetector;
  navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('denied', 'NotAllowedError'); };
`;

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
      await page.clock.setFixedTime(NOW_MS);

      await page.goto(`${seeded.url}/#/flights`, { waitUntil: 'networkidle' });
      await page.waitForSelector('.flight-list');
      await assertNoHorizontalOverflow(page, 'seeded-upcoming');

      const upcomingNumbers = await page.locator('.flight-list .flight-number').allTextContents();
      assert.deepEqual(upcomingNumbers, EXPECTED_UPCOMING, 'upcoming order matches §9');
      assert.ok((await page.locator('.flight-hero').textContent())?.includes('AF1234'), 'hero shows AF1234');
      assert.ok((await page.locator('#main-content').textContent())?.includes('Annulé'), 'cancelled badge shown');

      // Lot 2: airline monogram badge, active row live progress bar, conditional metadata chips, and undo delete.
      const afRow = page.locator('#flight-fake-af1234');
      assert.ok(await afRow.evaluate((el) => el.classList.contains('flight-row--active')), 'AF1234 is active');
      assert.equal(await afRow.locator('.airline-badge').textContent(), 'AF', 'monogram badge rendered');
      assert.equal(await afRow.locator('.flight-row-progress').count(), 1, 'active flight shows mini progress bar');
      const afChips = await afRow.locator('.flight-meta-chip').allTextContents();
      assert.deepEqual(afChips, ['T2E · Porte K42', 'Airbus A350-900']);
      assert.equal(
        await page.locator('#flight-fake-af6204 .flight-meta-chip').count(),
        0,
        'empty metadata stays clean',
      );

      const seededCounter = page.locator('.board-strip .sf').last();
      await page.locator('#flight-fake-lh400 .flight-row-kbd-delete').focus();
      await page.locator('#flight-fake-lh400 .flight-row-kbd-delete').click();
      await page.waitForSelector('.undo-toast');
      assert.equal(await page.locator('#flight-fake-lh400').count(), 0, 'deleted flight hidden optimistically');
      assert.equal(await seededCounter.getAttribute('aria-label'), '11 vols au carnet');
      assert.equal((await seededCounter.textContent())?.replace(/\s/g, ''), '11');
      await page.locator('.undo-toast-btn').click();
      await page.waitForSelector('#flight-fake-lh400');
      assert.equal(await page.locator('.undo-toast').count(), 0, 'undo dismisses toast and restores flight');

      // Top counter shows the TOTAL (7 upcoming + 5 past), not just the upcoming count.
      assert.equal(await seededCounter.getAttribute('aria-label'), '12 vols au carnet');
      assert.equal((await seededCounter.textContent())?.replace(/\s/g, ''), '12');

      await page.getByRole('button', { name: /Passés \(5\)/ }).click();
      await page.waitForSelector('.flight-list');
      await assertNoHorizontalOverflow(page, 'seeded-past');

      const pastNumbers = await page.locator('.flight-list .flight-number').allTextContents();
      assert.deepEqual(pastNumbers, EXPECTED_PAST, 'past order matches §9');
      assert.ok((await page.locator('#main-content').textContent())?.includes('Dérouté → BOS'), 'diverted badge shown');
      await ctx.close();
      process.stdout.write('PASS e2e: seeded upcoming/past order, living rows & undo delete (390x844)\n');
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
      const emptyCounter = page.locator('.board-strip .sf').last();
      assert.equal(await emptyCounter.getAttribute('aria-label'), '0 vol au carnet');
      assert.equal((await emptyCounter.textContent())?.replace(/\s/g, ''), '00');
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
      // The banner renders on redirect, before GET /api/flights returns: wait for the list rows.
      await page.waitForSelector('.flight-list .flight-number');
      assert.deepEqual(await page.locator('.flight-list .flight-number').allTextContents(), ['AF1234']);

      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForSelector('.flight-list');
      assert.deepEqual(await page.locator('.flight-list .flight-number').allTextContents(), ['AF1234']);

      await ctx.close();
      process.stdout.write('PASS e2e: empty state, lookup error, add AF1234 & persistence (390x844)\n');
    } finally {
      await empty.close();
    }

    // 3. Boarding pass (J6): without BarcodeDetector only the paste path is offered; a pasted BCBP
    //    pre-fills the add screen; a refused camera falls back to that same paste path.
    const bcbp = await startTestServer(false);
    try {
      // The first SW install claims the page and triggers a reload (src/sw/register.ts), which would drop
      // the in-memory prefill mid-test; offline behaviour is covered elsewhere, so the SW is blocked here.
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        reducedMotion: 'reduce',
        serviceWorkers: 'block',
      });
      await ctx.addCookies([{ name: bcbp.cookieName, value: bcbp.cookieValue, url: bcbp.url }]);
      const page = await ctx.newPage();
      const pageErrors: string[] = [];
      page.on('pageerror', (e) => pageErrors.push(e.message));
      // Privacy: the PNR and the passenger name are decoded in the browser and must never be sent.
      const sentToServer: string[] = [];
      page.on('request', (req) => sentToServer.push(`${req.url()} ${req.postData() ?? ''}`));
      await page.clock.setFixedTime(NOW_MS);

      await page.goto(`${bcbp.url}/#/flights/new`, { waitUntil: 'networkidle' });
      await page.getByRole('link', { name: 'Importer une carte d’embarquement' }).click();
      await page.waitForSelector('#bcbp-text');
      assert.equal(await page.getByRole('button', { name: 'Scanner la carte' }).count(), 0, 'no scan button');
      assert.ok(
        (await page.locator('.field-hint').first().textContent())?.includes('scan caméra n’est pas disponible'),
      );
      await assertNoHorizontalOverflow(page, 'boarding-pass');

      await page.fill('#bcbp-text', 'AF0834 CDGJFK 15JUN26');
      await page.getByRole('button', { name: 'Utiliser cette carte' }).click();
      await page.waitForSelector('.field-error');
      assert.ok(
        (await page.locator('.field-error').textContent())?.includes('pas une carte d’embarquement'),
        'typed error on invalid text',
      );
      assert.equal(await page.inputValue('#bcbp-text'), 'AF0834 CDGJFK 15JUN26', 'input kept after error');

      await page.fill('#bcbp-text', BCBP_AF);
      await page.getByRole('button', { name: 'Utiliser cette carte' }).click();
      await page.waitForSelector('#flightNumber');
      assert.equal(await page.inputValue('#flightNumber'), 'AF834');
      assert.equal(await page.inputValue('#date'), '2026-06-15');
      assert.equal(await page.inputValue('#origin'), 'CDG');
      assert.equal(await page.inputValue('#destination'), 'JFK');
      await page.waitForSelector('#origin-hint');
      await page.waitForSelector('#destination-hint');
      assert.equal(
        await page.locator('.lookup-status--ok').textContent(),
        'Carte d’embarquement lue : AF834 · CDG → JFK · lun. 15 juin · siège 012A',
      );
      await assertNoHorizontalOverflow(page, 'add-flight-prefilled');

      // The prefill is a one-shot hand-off: leaving the add screen drops it.
      await page.getByRole('link', { name: 'Retour aux vols' }).click();
      await page.waitForSelector('.empty-state');
      await page.getByRole('link', { name: 'Ajouter un vol' }).click();
      await page.waitForSelector('#flightNumber');
      assert.equal(await page.inputValue('#flightNumber'), '', 'prefill dropped');
      assert.equal(await page.inputValue('#origin'), '');
      assert.equal(await page.locator('.lookup-status').count(), 0, 'no stale notice');
      assert.ok(sentToServer.length > 0, 'requests were observed');
      for (const sent of sentToServer) {
        assert.ok(!/ABC123|DUPONT/i.test(sent), `PNR or name sent to the server: ${sent}`);
      }
      assert.deepEqual(pageErrors, []);
      await ctx.close();

      const deniedCtx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        reducedMotion: 'reduce',
        serviceWorkers: 'block',
      });
      await deniedCtx.addCookies([{ name: bcbp.cookieName, value: bcbp.cookieValue, url: bcbp.url }]);
      const deniedPage = await deniedCtx.newPage();
      await deniedPage.addInitScript(FAKE_CAMERA_DENIED);
      await deniedPage.clock.setFixedTime(NOW_MS);
      await deniedPage.goto(`${bcbp.url}/#/flights/bcbp`, { waitUntil: 'networkidle' });
      await deniedPage.waitForSelector('#bcbp-text');
      await deniedPage.getByRole('button', { name: 'Scanner la carte' }).click();
      await deniedPage.waitForSelector('.field-hint:has-text("Accès à la caméra refusé")');
      assert.equal(await deniedPage.locator('.scan-video').count(), 0, 'camera stopped after refusal');
      await deniedPage.fill('#bcbp-text', BCBP_AF);
      await deniedPage.getByRole('button', { name: 'Utiliser cette carte' }).click();
      await deniedPage.waitForSelector('#flightNumber');
      assert.equal(await deniedPage.inputValue('#flightNumber'), 'AF834', 'paste works after camera refusal');
      await deniedCtx.close();
      process.stdout.write('PASS e2e: boarding-pass paste pre-fills add screen, refused camera falls back (390x844)\n');
    } finally {
      await bcbp.close();
    }
  } finally {
    await browser.close();
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  await main();
}
