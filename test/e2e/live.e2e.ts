import assert from 'node:assert/strict';
import { type Browser, chromium, type Page } from 'playwright';
import { computeFlightProgress, formatProgressPercent, withLivePosition } from '../../src/shared/flightProgress.ts';
import { startTestServer } from './flights.e2e.ts';
import { waitForExpr } from './poll.ts';

const NOW_MS = Date.parse('2026-06-15T12:00:00.000Z');
const TILEJSON =
  '{"tilejson":"3.0.0","tiles":["https://tiles.openfreemap.org/planet/20260101/{z}/{x}/{y}.pbf"],"minzoom":0,"maxzoom":14}';
const CHROMIUM_ARGS = [
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist',
  '--disable-dev-shm-usage',
];

type Server = Awaited<ReturnType<typeof startTestServer>>;

async function openSheet(browser: Browser, srv: Server, tickable = false): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await ctx.addCookies([{ name: srv.cookieName, value: srv.cookieValue, url: srv.url }]);
  await ctx.route('https://tiles.openfreemap.org/**', (route) => {
    const isJson = route.request().url() === 'https://tiles.openfreemap.org/planet';
    return route.fulfill({
      status: 200,
      contentType: isJson ? 'application/json' : 'application/x-protobuf',
      headers: { 'access-control-allow-origin': '*' },
      body: isJson ? TILEJSON : Buffer.alloc(0),
    });
  });
  const page = await ctx.newPage();
  if (tickable) {
    // Timers keep running, and the test can jump forward to fire the sheet's one-minute refresh.
    await page.clock.install({ time: NOW_MS });
    await page.clock.resume();
  } else {
    await page.clock.setFixedTime(NOW_MS);
  }
  await page.goto(`${srv.url}/#/globe`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-globe-status="ready"]', { timeout: 15_000 });
  await waitForExpr(page, `document.querySelectorAll('.globe-plane').length === 1`);
  await page.locator('.globe-plane').click();
  await page.waitForSelector('.bottom-sheet[data-snap="peek"]');
  return page;
}

async function main(): Promise<void> {
  const browser = await chromium.launch({ headless: true, args: CHROMIUM_ARGS });
  try {
    const fresh = await startTestServer(true, { live: 'fresh' });
    try {
      const page = await openSheet(browser, fresh, true);
      const weatherCalls: string[] = [];
      page.on('request', (r) => r.url().includes('/api/weather') && weatherCalls.push(r.url()));
      assert.equal(await page.locator('.globe-plane').getAttribute('aria-label'), 'AF1234, position en direct');
      const [plane] = await page.evaluate<Array<{ progress: { position: number[] } }>>(
        `document.querySelector('.globe-canvas').__flapsGlobe.getPlanes()`,
      );
      assert.deepEqual(plane?.progress.position, [-30.4, 52.1], 'marker sits on the live position');

      const badge = page.getByTestId('flight-live');
      assert.equal((await badge.textContent())?.trim(), 'En direct');
      assert.match(
        (await page.locator('.flight-sheet-estimate time').textContent()) ?? '',
        /^mis à jour à \d{2}:\d{2}$/,
      );

      const flights = await page.evaluate<{ upcoming: Array<Record<string, unknown>> }>(
        `fetch('/api/flights').then((r) => r.json())`,
      );
      const af = flights.upcoming.find((f) => f.flightNumber === 'AF1234') as never;
      const shown = withLivePosition(af, computeFlightProgress(af, NOW_MS), NOW_MS);
      assert.ok(shown.live, 'API returns the live position');
      assert.equal(await page.getByTestId('flight-progress').textContent(), formatProgressPercent(shown.fraction));
      assert.notEqual(
        formatProgressPercent(shown.fraction),
        formatProgressPercent(computeFlightProgress(af, NOW_MS).fraction),
      );

      await page.locator('.bottom-sheet-handle').click();
      await page.waitForSelector('.bottom-sheet[data-snap="half"]');
      await page.locator('.bottom-sheet-handle').click();
      await page.waitForSelector('.bottom-sheet[data-snap="open"]');
      assert.equal(await page.locator('.flight-timeline-step').count(), 5, 'five-step flight timeline rendered');
      const sheet = (await page.locator('.bottom-sheet').textContent()) ?? '';
      assert.match(sheet, /36\s000 ft/u);
      assert.match(sheet, /485 kt/);
      assert.match(sheet, /Retard \+25 min/);
      assert.match(sheet, /Airbus A350-900/);
      assert.match(sheet, /F-HTYA/);
      assert.match(sheet, /Terminal 2E/);
      assert.match(sheet, /Porte K42/);
      assert.match(sheet, /Position simulée par le fournisseur de démonstration/);
      assert.ok(!sheet.includes('adsb.lol'), 'the fake provider is never presented as ADS-B');
      await page.waitForSelector('[data-testid="flight-weather"] li');
      assert.equal(await page.locator('[data-testid="flight-weather"] li').count(), 2, 'weather for both airports');
      const weather = (await page.getByTestId('flight-weather').textContent()) ?? '';
      assert.ok(weather.includes('CDG') && weather.includes('JFK') && weather.includes('METAR'), weather);
      // The open sheet reads the weather again after a minute and keeps showing the METAR meanwhile.
      const before = weatherCalls.length;
      await page.clock.fastForward(61_000);
      for (let i = 0; i < 50 && weatherCalls.length === before; i++) await page.waitForTimeout(100);
      assert.equal(weatherCalls.length, before + 1, 'one more /api/weather call after a minute');
      assert.equal(await page.locator('[data-testid="flight-weather"] li').count(), 2, 'METAR stays displayed');
      process.stdout.write('PASS e2e (live): marker, badge, timestamp, speed/altitude, weather (390x844)\n');
    } finally {
      await fresh.close();
    }

    const stale = await startTestServer(true, { live: 'stale' });
    try {
      const page = await openSheet(browser, stale);
      assert.equal(await page.locator('.globe-plane').getAttribute('aria-label'), 'AF1234, position estimée');
      assert.equal(await page.getByTestId('flight-live').count(), 0, 'no live badge for a stale position');
      assert.ok((await page.locator('.bottom-sheet').textContent())?.includes('position estimée'));
      process.stdout.write('PASS e2e (live): stale position falls back to the estimate\n');
    } finally {
      await stale.close();
    }
  } finally {
    await browser.close();
  }
}

await main();
