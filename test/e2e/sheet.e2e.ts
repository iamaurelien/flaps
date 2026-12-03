import assert from 'node:assert/strict';
import { type BrowserContext, chromium, type Page, webkit } from 'playwright';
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
  await page.addInitScript(CSP_PROBE);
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
  const gapDeg = (x: number, y: number): number => Math.abs(((((x - y) % 360) + 540) % 360) - 180);
  // On-screen nose = heading + where geographic north points on screen, measured independently of plane.ts
  // with map.project, at bearing 0, 15 and -30 (regression: the bearing was once subtracted twice).
  for (const bearing of [0, 15, -30]) {
    const probe = await page.evaluate<{ matrix: string; iconMatrix: string; north: number; bearing: number }>(`(() => {
      const map = document.querySelector('.globe-canvas').__flapsGlobe.map;
      map.jumpTo({ bearing: ${bearing} });
      const el = document.querySelector('.globe-plane');
      // Centre of the (rotated) button's box = the marker anchor, in container pixels.
      const r = el.getBoundingClientRect();
      const c = map.getContainer().getBoundingClientRect();
      const { lng, lat } = map.unproject([(r.left + r.right) / 2 - c.left, (r.top + r.bottom) / 2 - c.top]);
      const a = map.project([lng, lat]);
      const b = map.project([lng, lat + 0.5]);
      return {
        matrix: getComputedStyle(el).transform,
        iconMatrix: getComputedStyle(el.querySelector('svg')).transform,
        north: (Math.atan2(b.x - a.x, -(b.y - a.y)) * 180) / Math.PI,
        bearing: map.getBearing(),
      };
    })()`);
    assert.equal(probe.bearing, bearing);
    const screen = angle(probe.matrix) + angle(probe.iconMatrix);
    const wanted = expected.headingDeg + probe.north;
    assert.ok(
      gapDeg(screen, wanted) <= 1,
      `bearing ${bearing}: nose at ${screen}°, expected heading + north ${wanted}°`,
    );
  }
  await page.evaluate(`document.querySelector('.globe-canvas').__flapsGlobe.map.jumpTo({ bearing: 0 })`);
  void plane.correction;
  void plane.matrix;
  void plane.iconMatrix;

  // Keyboard rotation is disabled like drag and touch: Shift+Arrow keeps the bearing at 0.
  await page.locator('canvas.maplibregl-canvas').focus();
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  await page.waitForTimeout(400);
  assert.equal(
    await page.evaluate<number>(`document.querySelector('.globe-canvas').__flapsGlobe.map.getBearing()`),
    0,
    'Shift+Arrow must not rotate the map',
  );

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
  assert.deepEqual(await page.evaluate<string[]>('window.__csp'), [], 'zero CSP violations');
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

const CSP_PROBE =
  "window.__csp=[];document.addEventListener('securitypolicyviolation',e=>window.__csp.push(e.effectiveDirective+':'+e.blockedURI));";

/**
 * WebKit: sheet opened from "Trajets" by keyboard, Escape, focus restored, reduced motion, 375/390 px, zero CSP
 * violation. With WebGL, also the plane button. Opt-out for hosts without WebKit libraries: FLAPS_E2E_SKIP_WEBKIT=1.
 */
async function webkitSuite(srv: Server): Promise<void> {
  const browser = await webkit.launch({ headless: true });
  try {
    for (const width of [375, 390]) {
      const ctx = await newContext(browser, srv, { reducedMotion: 'reduce', width });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.addInitScript(CSP_PROBE);
      await page.clock.setFixedTime(NOW_MS);
      await page.goto(`${srv.url}/#/globe`, { waitUntil: 'networkidle' });
      await page.waitForSelector(
        '.globe-stage[data-globe-status="ready"], .globe-stage[data-globe-status="no-webgl"]',
        {
          timeout: 15_000,
        },
      );
      const webgl = (await page.getAttribute('.globe-stage', 'data-webgl')) === '1';

      // Trips sheet, keyboard only.
      await page.getByRole('button', { name: 'Trajets' }).focus();
      await page.keyboard.press('Enter');
      await page.waitForSelector('.bottom-sheet[data-snap="open"] #trips-sheet-title');
      assert.equal(await active(page), 'trips-sheet-title', `WebKit ${width}: focus on the title`);
      await waitForExpr(page, `document.querySelectorAll('.bottom-sheet .flight-row').length === 12`);
      assert.equal(
        await page.evaluate<string>(`getComputedStyle(document.querySelector('.bottom-sheet')).transitionDuration`),
        '0s',
        `WebKit ${width}: reduced motion`,
      );
      const w = await page.evaluate<{ sw: number; iw: number; content: number }>(`(() => {
        const c = document.querySelector('.bottom-sheet-content');
        return { sw: document.documentElement.scrollWidth, iw: window.innerWidth, content: c.scrollWidth - c.clientWidth };
      })()`);
      assert.ok(w.sw <= w.iw && w.content <= 0, `WebKit ${width}: horizontal overflow ${JSON.stringify(w)}`);
      await page.keyboard.press('Escape');
      await page.waitForSelector('[role="dialog"]', { state: 'detached' });
      assert.equal(
        await page.evaluate<boolean>(`document.activeElement?.textContent === 'Trajets'`),
        true,
        `WebKit ${width}: focus restored on Trajets`,
      );

      if (webgl) {
        await waitForExpr(page, `document.querySelectorAll('.globe-plane').length === 1`);
        await page.locator('.globe-plane').focus();
        await page.keyboard.press('Enter');
        await page.waitForSelector('.bottom-sheet[data-snap="peek"] #flight-sheet-title');
        assert.equal(await active(page), 'flight-sheet-title', `WebKit ${width}: focus on the flight title`);
        await page.keyboard.press('Escape');
        await page.waitForSelector('[role="dialog"]', { state: 'detached' });
        assert.ok((await active(page)).includes('globe-plane'), `WebKit ${width}: focus restored on the plane`);
      }

      assert.deepEqual(await page.evaluate<string[]>('window.__csp'), [], `WebKit ${width}: CSP violations`);
      assert.deepEqual(errors, [], `WebKit ${width}: page errors`);
      await ctx.close();
      process.stdout.write(
        `PASS e2e (sheet, WebKit ${width}px, WebGL=${webgl ? 1 : 0}): Trajets by keyboard, Escape, focus restored, reduced motion, no overflow, 0 CSP violation${webgl ? ', plane' : ''}\n`,
      );
    }
  } finally {
    await browser.close();
  }
}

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
    if (process.env.FLAPS_E2E_SKIP_WEBKIT === '1') {
      // Explicit, logged opt-out for hosts without WebKit system libraries. CI never sets it.
      process.stdout.write('SKIP e2e (sheet, WebKit): FLAPS_E2E_SKIP_WEBKIT=1\n');
    } else {
      await webkitSuite(srv);
    }
  } finally {
    clearTimeout(watchdog);
    await browser.close();
    await srv.close();
  }
}

await main();
