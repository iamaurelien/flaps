import assert from 'node:assert/strict';
import { type BrowserContext, chromium, type Page } from 'playwright';
import { computeFlightProgress, formatProgressPercent } from '../../src/shared/flightProgress.ts';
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

async function newContext(
  browser: import('playwright').Browser,
  srv: Server,
  opts: { reducedMotion: 'reduce' | 'no-preference'; width?: number },
): Promise<BrowserContext> {
  const ctx = await browser.newContext({
    viewport: { width: opts.width ?? 390, height: 844 },
    reducedMotion: opts.reducedMotion,
    serviceWorkers: 'block',
  });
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
  return ctx;
}

async function openGlobe(ctx: BrowserContext, srv: Server): Promise<Page> {
  const page = await ctx.newPage();
  // The browser clock is pinned to the server's NOW so AF1234 is in flight.
  await page.clock.setFixedTime(NOW_MS);
  await page.goto(`${srv.url}/#/globe`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-globe-status="ready"][data-globe-arcs="11"]', { timeout: 15_000 });
  await waitForExpr(page, `document.querySelectorAll('.globe-plane').length === 1`);
  return page;
}

const active = (page: Page): Promise<string> =>
  page.evaluate<string>(
    `(() => { const a = document.activeElement; return a ? (a.id || a.className || a.tagName) : ''; })()`,
  );

async function keyboardSuite(browser: import('playwright').Browser, srv: Server): Promise<void> {
  const ctx = await newContext(browser, srv, { reducedMotion: 'reduce' });
  const page = await openGlobe(ctx, srv);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  // Keyboard only: Tab until the plane button has focus.
  let reached = false;
  for (let i = 0; i < 20 && !reached; i++) {
    await page.keyboard.press('Tab');
    reached = (await active(page)).includes('globe-plane');
  }
  assert.ok(reached, 'Tab reaches the plane button');
  assert.equal(await page.locator('.globe-plane').getAttribute('aria-label'), 'AF1234, position estimée');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.bottom-sheet[data-snap="peek"]');

  const dialog = page.getByRole('dialog');
  assert.equal(await dialog.getAttribute('aria-modal'), 'false');
  assert.equal(await dialog.getAttribute('class'), 'bottom-sheet');
  const labelledBy = await dialog.getAttribute('aria-labelledby');
  assert.equal(labelledBy, 'flight-sheet-title');
  assert.equal(await active(page), 'flight-sheet-title', 'focus on the title');
  assert.equal(await page.locator('#flight-sheet-title').getAttribute('aria-label'), null);
  assert.equal(await dialog.getAttribute('data-snap'), 'peek');

  // Handle: 44 px button, Arrow keys and Enter change detent.
  const handle = page.locator('.bottom-sheet-handle');
  const box = await handle.boundingBox();
  assert.ok(box && box.height >= 44, `handle height ${box?.height}`);
  assert.equal(await handle.getAttribute('aria-expanded'), 'false');
  await handle.focus();
  await page.keyboard.press('ArrowUp');
  assert.equal(await handle.getAttribute('aria-expanded'), 'true');
  assert.equal(await dialog.getAttribute('data-snap'), 'open');
  await page.keyboard.press('ArrowDown');
  assert.equal(await dialog.getAttribute('data-snap'), 'peek');
  await page.keyboard.press('Enter');
  assert.equal(await dialog.getAttribute('data-snap'), 'open');
  await page.keyboard.press('Space');
  assert.equal(await dialog.getAttribute('data-snap'), 'peek');

  // Sheet content derives from the same function as the unit tests.
  const flights = await page.evaluate<{ upcoming: Array<Record<string, unknown>> }>(
    `fetch('/api/flights').then((r) => r.json())`,
  );
  const af = flights.upcoming.find((f) => f.flightNumber === 'AF1234');
  assert.ok(af, 'AF1234 in API');
  const expected = computeFlightProgress(af as never, NOW_MS);
  assert.equal(expected.phase, 'airborne');
  assert.equal(await page.getByTestId('flight-progress').textContent(), formatProgressPercent(expected.fraction));
  assert.equal(formatProgressPercent(expected.fraction), '32\u202F%');
  assert.equal(await page.locator('.flight-sheet-preview').getAttribute('data-progress'), expected.fraction.toFixed(4));
  assert.ok((await page.locator('.bottom-sheet').textContent())?.includes('position estimée'));

  // Plane rotation = heading ±1°, and the on-screen angle follows north on the globe.
  const plane = await page.evaluate<{
    rotation: number;
    correction: number;
    matrix: string;
    iconMatrix: string;
  }>(`(() => {
    const h = document.querySelector('.globe-canvas').__flapsGlobe;
    const [p] = h.getPlanes();
    const el = document.querySelector('.globe-plane');
    return {
      rotation: p.rotation,
      correction: p.northCorrection,
      matrix: getComputedStyle(el).transform,
      iconMatrix: getComputedStyle(el.querySelector('svg')).transform,
    };
  })()`);
  assert.ok(
    Math.abs(plane.rotation - expected.headingDeg) <= 1,
    `rotation ${plane.rotation} vs ${expected.headingDeg}`,
  );
  const angle = (m: string): number => {
    const v = m
      .match(/matrix\(([^)]+)\)/)?.[1]
      ?.split(',')
      .map(Number) ?? [1, 0];
    return (Math.atan2(v[1] ?? 0, v[0] ?? 1) * 180) / Math.PI;
  };
  const screen = angle(plane.matrix) + angle(plane.iconMatrix);
  const wanted = expected.headingDeg + plane.correction;
  const gap = Math.abs(((((screen - wanted) % 360) + 540) % 360) - 180);
  assert.ok(gap <= 1, `on-screen angle ${screen} vs heading + north ${wanted}`);

  // Reduced motion: no transition. Safe area and geometry.
  assert.equal(
    await page.evaluate<string>(`getComputedStyle(document.querySelector('.bottom-sheet')).transitionDuration`),
    '0s',
  );
  const geometry = await page.evaluate<{
    dockBottom: number;
    innerHeight: number;
    space: string;
    scrollW: number;
    innerW: number;
  }>(
    `(() => ({
      dockBottom: document.querySelector('.bottom-sheet-dock').getBoundingClientRect().bottom,
      innerHeight: window.innerHeight,
      space: getComputedStyle(document.documentElement).getPropertyValue('--tabbar-space').trim(),
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth,
    }))()`,
  );
  assert.ok(geometry.space.includes('env(safe-area-inset-bottom)') || geometry.space.includes('84px'));
  assert.ok(geometry.dockBottom <= geometry.innerHeight - 84, `sheet bottom ${geometry.dockBottom} above the tab bar`);
  assert.ok(geometry.scrollW <= geometry.innerW, 'no horizontal scroll at 390');

  // Drag on the handle (Pointer Events): a slow upward drag past 25 % opens, a downward one goes back.
  const hb = await handle.boundingBox();
  assert.ok(hb);
  const cx = hb.x + hb.width / 2;
  const cy = hb.y + hb.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) {
    await page.mouse.move(cx, cy - i * 20);
    await page.waitForTimeout(40);
  }
  await page.mouse.up();
  assert.equal(await dialog.getAttribute('data-snap'), 'open', 'drag up opens');
  const hb2 = await handle.boundingBox();
  assert.ok(hb2);
  await page.mouse.move(hb2.x + hb2.width / 2, hb2.y + 20);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) {
    await page.mouse.move(hb2.x + hb2.width / 2, hb2.y + 20 + i * 20);
    await page.waitForTimeout(40);
  }
  await page.mouse.up();
  assert.equal(await dialog.getAttribute('data-snap'), 'peek', 'drag down goes to preview');

  // Escape closes and focus returns to the plane.
  await page.keyboard.press('Escape');
  await page.waitForSelector('[role="dialog"]', { state: 'detached' });
  assert.ok((await active(page)).includes('globe-plane'), `focus restored, got ${await active(page)}`);

  // Trips list: opens from the header button, rows are FlightRow, picking a row opens its sheet.
  await page.getByRole('button', { name: 'Trajets' }).click();
  await page.waitForSelector('[role="dialog"]');
  assert.equal(await page.locator('#trips-sheet-title').textContent(), 'Trajets');
  assert.equal(await active(page), 'trips-sheet-title');
  assert.equal(await page.locator('.bottom-sheet .flight-row').count(), 12);
  assert.equal(await page.locator('.bottom-sheet .icon-btn[aria-label^="Supprimer"]').count(), 0, 'read-only rows');
  await page.locator('.bottom-sheet .flight-row-main', { hasText: 'AF1234' }).click();
  await page.waitForSelector('#flight-sheet-title');
  assert.equal(await page.locator('.bottom-sheet').count(), 1);
  await page.keyboard.press('Escape');
  await page.waitForSelector('[role="dialog"]', { state: 'detached' });
  assert.equal(await page.evaluate<boolean>(`document.activeElement?.textContent === 'Trajets'`), true);

  // Regression (CI): Escape pressed right after opening, before any paint, still closes the sheet.
  await page.getByRole('button', { name: 'Trajets' }).click();
  await page.keyboard.press('Escape');
  await page.waitForSelector('[role="dialog"]', { state: 'detached', timeout: 5_000 });
  assert.equal(await page.evaluate<boolean>(`document.activeElement?.textContent === 'Trajets'`), true);

  // Map stays usable while a sheet is open (aria-modal=false): the canvas still receives pointer events.
  await page.getByRole('button', { name: 'Trajets' }).click();
  await page.waitForSelector('[role="dialog"]');
  const hit = await page.evaluate<boolean>(`document.elementFromPoint(195, 150)?.closest('.globe-canvas') !== null`);
  assert.equal(hit, true, 'map receives pointer events above the sheet');

  // Trigger gone from the DOM: focus falls back to the globe stage (documented), never to <body>.
  await page.keyboard.press('Escape');
  await page.waitForSelector('[role="dialog"]', { state: 'detached' });
  await page.locator('.globe-plane').focus();
  await page.keyboard.press('Enter');
  await page.waitForSelector('.bottom-sheet[data-snap="peek"]');
  await page.evaluate(`document.querySelector('.globe-plane').remove()`);
  await page.keyboard.press('Escape');
  await page.waitForSelector('[role="dialog"]', { state: 'detached' });
  assert.ok((await active(page)).includes('globe-stage'), `fallback focus, got ${await active(page)}`);

  assert.deepEqual(errors, []);
  await ctx.close();
  process.stdout.write('PASS e2e (sheet): keyboard, focus, rotation, progress, drag, reduced motion, trips list\n');
}

async function widthSuite(browser: import('playwright').Browser, srv: Server): Promise<void> {
  for (const width of [375, 390]) {
    const ctx = await newContext(browser, srv, { reducedMotion: 'reduce', width });
    const page = await openGlobe(ctx, srv);
    await page.locator('.globe-plane').click();
    await page.getByRole('button', { name: 'Déployer la feuille' }).click();
    await page.waitForSelector('.bottom-sheet[data-snap="open"]');
    for (const open of ['flight', 'trips']) {
      if (open === 'trips') {
        await page.getByRole('button', { name: 'Fermer' }).click();
        await page.getByRole('button', { name: 'Trajets' }).click();
        await page.waitForSelector('.bottom-sheet[data-snap="open"] #trips-sheet-title');
      }
      const w = await page.evaluate<{ sw: number; iw: number; content: number; box: number }>(`(() => {
        const c = document.querySelector('.bottom-sheet-content');
        const b = document.querySelector('.bottom-sheet');
        return { sw: document.documentElement.scrollWidth, iw: window.innerWidth, content: c.scrollWidth - c.clientWidth, box: b.scrollWidth - b.clientWidth };
      })()`);
      assert.ok(
        w.sw <= w.iw && w.content <= 0 && w.box <= 0,
        `horizontal overflow at ${width}px (${open}): ${JSON.stringify(w)}`,
      );
    }
    await ctx.close();
  }
  process.stdout.write('PASS e2e (sheet): no horizontal scroll at 375 and 390 px\n');
}

async function motionSuite(browser: import('playwright').Browser, srv: Server): Promise<void> {
  const ctx = await newContext(browser, srv, { reducedMotion: 'no-preference' });
  const page = await openGlobe(ctx, srv);
  await page.locator('.globe-plane').click();
  await page.waitForSelector('.bottom-sheet[data-snap="peek"]');
  const t = await page.evaluate<{ duration: string; property: string; fn: string }>(`(() => {
    const s = getComputedStyle(document.querySelector('.bottom-sheet'));
    return { duration: s.transitionDuration, property: s.transitionProperty, fn: s.transitionTimingFunction };
  })()`);
  assert.equal(t.duration, '0.24s');
  assert.equal(t.property, 'transform');
  assert.ok(t.fn.includes('0.23, 1, 0.32, 1'), t.fn);
  await ctx.close();
  process.stdout.write('PASS e2e (sheet): 240 ms transform transition without reduced motion\n');
}

const WATCHDOG_MS = 5 * 60_000;

async function main(): Promise<void> {
  const watchdog = setTimeout(() => {
    process.stderr.write('sheet e2e watchdog: aborting\n');
    process.exit(1);
  }, WATCHDOG_MS);
  const srv = await startTestServer(true);
  const browser = await chromium.launch({ headless: true, args: CHROMIUM_ARGS });
  try {
    await keyboardSuite(browser, srv);
    await widthSuite(browser, srv);
    await motionSuite(browser, srv);
  } finally {
    clearTimeout(watchdog);
    await browser.close();
    await srv.close();
  }
}

await main();
