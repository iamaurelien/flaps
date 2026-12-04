import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { chromium } from 'playwright';
import { FakeProvider } from '../src/mock/FakeProvider.ts';
import { FakeWeather } from '../src/mock/FakeWeather.ts';
import { seedFakeFlights } from '../src/mock/seed.ts';
import { loadAirports } from '../src/server/airports.ts';
import { createApp } from '../src/server/app.ts';
import { sessionCookieName } from '../src/server/auth/routes.ts';
import { AuthStore } from '../src/server/auth/store.ts';
import { SimpleWebAuthnService } from '../src/server/auth/webauthn.ts';
import { loadConfig } from '../src/server/config.ts';
import { openDatabase } from '../src/server/db/sqlite.ts';
import { FlightRepo } from '../src/server/flights/repo.ts';
import { createLogger } from '../src/server/logger.ts';
import { FakeLookup } from '../src/server/lookup/fake.ts';
import { waitForExpr } from '../test/e2e/poll.ts';

const OUT_DIR = resolve('docs/screenshots/j2');
const J3_OUT_DIR = resolve('docs/screenshots/j3');
const NOW_MS = Date.parse('2026-06-15T12:00:00.000Z');
const THEMES = ['dark', 'light'] as const;
const USE_MOCK_TILES = process.env.FLAPS_SHOTS_MOCK_TILES === '1';

async function waitForBasemapTiles(page: import('playwright').Page): Promise<void> {
  await waitForExpr(
    page,
    `(() => { const m = document.querySelector('.globe-canvas')?.__flapsGlobe?.map; return Boolean(m && m.getSource('omt') && m.areTilesLoaded() && m.isStyleLoaded()); })()`,
    20_000,
  );
}

async function startShotServer() {
  const dataDir = mkdtempSync(join(tmpdir(), 'flaps-shots-'));
  const db = openDatabase(dataDir);
  const now = () => NOW_MS;
  const store = new AuthStore(db, now);
  const airports = loadAirports();
  const repo = new FlightRepo(db, airports, now);
  const lookup = new FakeLookup(new FakeProvider({ now: () => new Date(NOW_MS) }), airports, now);
  await seedFakeFlights(repo, airports, new Date(NOW_MS));

  const userId = randomUUID();
  const credId = randomBytes(16).toString('base64url');
  db.prepare('INSERT INTO users (id, display_name, created_at) VALUES (?, ?, ?)').run(userId, 'Pilote', NOW_MS);
  db.prepare(
    'INSERT INTO passkeys (id, user_id, public_key, counter, transports, device_type, backed_up, created_at, last_used_at) VALUES (?, ?, ?, 0, ?, ?, 0, ?, NULL)',
  ).run(credId, userId, new Uint8Array([1, 2, 3]), '[]', 'singleDevice', NOW_MS);
  const cookieValue = store.createSession(userId, credId, 30).cookieValue;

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
    cookieValue,
    close: async () => {
      await new Promise<void>((r) => server.close(() => r()));
      store.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

interface ShotCase {
  name: string;
  outDir?: string;
  viewport?: { width: number; height: number };
  fullPage?: boolean;
  run: (page: import('playwright').Page, baseUrl: string) => Promise<void>;
}

const SHOTS: readonly ShotCase[] = [
  {
    name: 'flights-list',
    run: async (page, baseUrl) => {
      await page.goto(`${baseUrl}/#/flights`, { waitUntil: 'networkidle' });
      await page.waitForSelector('.flight-list');
    },
  },
  {
    name: 'flights-empty',
    run: async (page, baseUrl) => {
      await page.route('**/api/flights', (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: '{"upcoming":[],"past":[]}' }),
      );
      await page.goto(`${baseUrl}/#/flights`, { waitUntil: 'networkidle' });
      await page.waitForSelector('.empty-state');
    },
  },
  {
    name: 'flights-add',
    run: async (page, baseUrl) => {
      await page.goto(`${baseUrl}/#/flights/new`, { waitUntil: 'networkidle' });
      await page.waitForSelector('#flightNumber');
      await page.fill('#flightNumber', 'AF1234');
      await page.fill('#date', '2026-06-15');
      await page.getByRole('button', { name: 'Rechercher l’itinéraire' }).click();
      await page.waitForSelector('.lookup-status--ok');
      await page.fill('#departureTime', '11:00');
      await page.fill('#arrivalTime', '13:00');
      await page.waitForSelector('.flight-preview');
      await page.evaluate('document.activeElement && document.activeElement.blur()');
    },
  },
  {
    name: 'flights-error',
    run: async (page, baseUrl) => {
      await page.route('**/api/flights', (route) =>
        route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"unavailable"}' }),
      );
      await page.goto(`${baseUrl}/#/flights`, { waitUntil: 'networkidle' });
      await page.waitForSelector('.notice-error');
    },
  },
  {
    name: 'globe',
    outDir: J3_OUT_DIR,
    viewport: { width: 390, height: 844 },
    fullPage: false,
    run: async (page, baseUrl) => {
      await page.goto(`${baseUrl}/#/globe`, { waitUntil: 'networkidle' });
      await page.waitForSelector('[data-globe-status="ready"]', { timeout: 15_000 });
      await page.waitForSelector('canvas.maplibregl-canvas');
      await waitForBasemapTiles(page);
      await page.waitForTimeout(400);
    },
  },
  {
    name: 'globe-arcs',
    outDir: J3_OUT_DIR,
    viewport: { width: 390, height: 844 },
    fullPage: false,
    run: async (page, baseUrl) => {
      await page.goto(`${baseUrl}/#/globe`, { waitUntil: 'networkidle' });
      await page.waitForSelector('[data-globe-status="ready"][data-globe-arcs="11"]', { timeout: 15_000 });
      await waitForExpr(
        page,
        `document.querySelector('.globe-canvas')?.__flapsGlobe?.getArcsData().features.length === 11`,
      );
      await page.waitForSelector('canvas.maplibregl-canvas');
      await waitForBasemapTiles(page);
      await page.waitForTimeout(500);
    },
  },
  {
    name: 'globe-active',
    outDir: J3_OUT_DIR,
    viewport: { width: 390, height: 844 },
    fullPage: false,
    run: async (page, baseUrl) => {
      await openActiveFlightSheet(page, baseUrl);
    },
  },
  {
    name: 'globe-sheet',
    outDir: J3_OUT_DIR,
    viewport: { width: 390, height: 844 },
    fullPage: false,
    run: async (page, baseUrl) => {
      await openActiveFlightSheet(page, baseUrl);
      await page.getByRole('button', { name: 'Déployer la feuille' }).click();
      await page.waitForSelector('.globe-stage[data-sheet="open"]');
      await page.waitForTimeout(300);
    },
  },
];

/** Globe with the AF1234 plane (clock pinned to NOW) and its sheet in the preview detent. */
async function openActiveFlightSheet(page: import('playwright').Page, baseUrl: string): Promise<void> {
  await page.clock.setFixedTime(NOW_MS);
  await page.goto(`${baseUrl}/#/globe`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-globe-status="ready"][data-globe-arcs="11"]', { timeout: 15_000 });
  await waitForExpr(
    page,
    `document.querySelector('.globe-canvas')?.__flapsGlobe?.getArcsData().features.length === 11 && document.querySelectorAll('.globe-plane').length === 1`,
  );
  await page.evaluate(`document.querySelector('.globe-canvas').__flapsGlobe.flyToFlight('AF1234')`);
  await waitForBasemapTiles(page);
  await page.waitForTimeout(500);
  await page.locator('.globe-plane').click();
  await page.waitForSelector('.globe-stage[data-sheet="peek"]');
  await page.waitForTimeout(300);
}

async function checkOverflow(page: import('playwright').Page, width: number, label: string): Promise<void> {
  const { scrollWidth, innerWidth } = await page.evaluate<{ scrollWidth: number; innerWidth: number }>(
    '({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth })',
  );
  if (scrollWidth > innerWidth) {
    throw new Error(`Horizontal overflow at ${width}px on ${label}: ${scrollWidth} > ${innerWidth}`);
  }
}

async function main(): Promise<void> {
  mkdirSync(OUT_DIR, { recursive: true });
  mkdirSync(J3_OUT_DIR, { recursive: true });
  const server = await startShotServer();
  const browser = await chromium.launch({
    headless: true,
    args: [
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist',
      '--disable-dev-shm-usage',
    ],
  });

  try {
    for (const theme of THEMES) {
      const context = await browser.newContext({
        viewport: { width: 375, height: 812 },
        deviceScaleFactor: 2,
        colorScheme: theme,
        locale: 'fr-FR',
        reducedMotion: 'reduce',
        serviceWorkers: 'block',
      });
      await context.addCookies([{ name: sessionCookieName(false), value: server.cookieValue, url: server.url }]);
      if (USE_MOCK_TILES) {
        const mockTileJson =
          '{"tilejson":"3.0.0","tiles":["https://tiles.openfreemap.org/planet/20260101/{z}/{x}/{y}.pbf"],"minzoom":0,"maxzoom":6}';
        await context.route('https://tiles.openfreemap.org/**', (route) => {
          const isJson = route.request().url() === 'https://tiles.openfreemap.org/planet';
          return route.fulfill({
            status: 200,
            contentType: isJson ? 'application/json' : 'application/x-protobuf',
            headers: { 'access-control-allow-origin': '*' },
            body: isJson ? mockTileJson : Buffer.alloc(0),
          });
        });
      }
      const externalRequests: string[] = [];

      for (const shot of SHOTS) {
        const page = await context.newPage();
        page.on('request', (req) => {
          const u = req.url();
          if (
            !u.startsWith(server.url) &&
            !u.startsWith('https://tiles.openfreemap.org/planet') &&
            !u.startsWith('data:') &&
            !u.startsWith('about:')
          ) {
            externalRequests.push(u);
          }
        });

        const vp = shot.viewport ?? { width: 375, height: 812 };
        await page.setViewportSize(vp);
        await shot.run(page, server.url);
        await page.evaluate('document.fonts.ready');
        await checkOverflow(page, vp.width, `${shot.name}-${theme}`);
        await page.screenshot({
          path: join(shot.outDir ?? OUT_DIR, `${shot.name}-${theme}.png`),
          fullPage: shot.fullPage ?? true,
        });

        if (!shot.viewport) {
          await page.setViewportSize({ width: 390, height: 844 });
          await checkOverflow(page, 390, `${shot.name}-${theme}`);
        }

        await page.close();
        process.stdout.write(`Captured ${shot.name}-${theme}.png (${vp.width}px overflow OK)\n`);
      }

      if (externalRequests.length > 0) {
        throw new Error(`Unexpected external requests: ${externalRequests.join(', ')}`);
      }
      await context.close();
    }
  } finally {
    await browser.close();
    await server.close();
  }
}

await main();
