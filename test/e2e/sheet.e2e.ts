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

  // Persistent TripsSheet is anchored at the bottom in peek state on load.
  await page.waitForSelector('.bottom-sheet[data-snap="peek"] #trips-sheet-title');

  // Keyboard only: Tab until the plane button has focus.
  let reached = false;
  for (let i = 0; i < 25 && !reached; i++) {
    await page.keyboard.press('Tab');
    reached = (await active(page)).includes('globe-plane');
  }
  assert.ok(reached, 'Tab reaches the plane button');
  assert.equal(await page.locator('.globe-plane').getAttribute('aria-label'), 'AF1234, position estimée');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.bottom-sheet[data-snap="peek"] #flight-sheet-title');

  const dialog = page.getByRole('dialog');
  assert.equal(await dialog.getAttribute('aria-modal'), 'false');
  assert.equal(await dialog.getAttribute('class'), 'bottom-sheet');
  const labelledBy = await dialog.getAttribute('aria-labelledby');
  assert.equal(labelledBy, 'flight-sheet-title');
  assert.equal(await active(page), 'flight-sheet-title', 'focus on the title');
  assert.equal(await page.locator('#flight-sheet-title').getAttribute('aria-label'), null);
  assert.equal(await dialog.getAttribute('data-snap'), 'peek');

  // Handle: 44 px button, Arrow keys step across 3 detents (peek/half/open) and Enter/Space cycle them.
  const handle = page.locator('.bottom-sheet-handle');
  const box = await handle.boundingBox();
  assert.ok(box && box.height >= 44, `handle height ${box?.height}`);
  assert.equal(await handle.getAttribute('aria-expanded'), 'false');
  await handle.focus();
  await page.keyboard.press('ArrowUp');
  assert.equal(await handle.getAttribute('aria-expanded'), 'true');
  assert.equal(await dialog.getAttribute('data-snap'), 'half');
  await page.keyboard.press('ArrowUp');
  assert.equal(await dialog.getAttribute('data-snap'), 'open');
  await page.keyboard.press('ArrowDown');
  assert.equal(await dialog.getAttribute('data-snap'), 'half');
  await page.keyboard.press('ArrowDown');
  assert.equal(await dialog.getAttribute('data-snap'), 'peek');
  assert.equal(await handle.getAttribute('aria-expanded'), 'false');
  await page.keyboard.press('Enter');
  assert.equal(await dialog.getAttribute('data-snap'), 'half');
  await page.keyboard.press('Space');
  assert.equal(await dialog.getAttribute('data-snap'), 'open');
  await page.keyboard.press('Enter');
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

  // Drag on the handle (Pointer Events): slow drags step cleanly across peek -> half -> open -> half -> peek.
  const dragHandle = async (deltaY: number): Promise<void> => {
    const b = await handle.boundingBox();
    assert.ok(b);
    const x = b.x + b.width / 2;
    const y = b.y + b.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    const steps = 10;
    for (let i = 1; i <= steps; i++) {
      await page.mouse.move(x, y + (deltaY * i) / steps);
      await page.waitForTimeout(35);
    }
    await page.mouse.up();
  };
  await dragHandle(-180);
  assert.equal(await dialog.getAttribute('data-snap'), 'half', 'drag up from peek lands on half');
  await dragHandle(-220);
  assert.equal(await dialog.getAttribute('data-snap'), 'open', 'drag up from half lands on open');
  await dragHandle(220);
  assert.equal(await dialog.getAttribute('data-snap'), 'half', 'drag down from open lands on half');
  await dragHandle(200);
  assert.equal(await dialog.getAttribute('data-snap'), 'peek', 'drag down from half lands on peek');

  // Escape closes FlightSheet, restores focus to the plane, and brings back persistent TripsSheet at peek.
  await page.keyboard.press('Escape');
  await page.waitForSelector('#flight-sheet-title', { state: 'detached' });
  await page.waitForSelector('.bottom-sheet[data-snap="peek"] #trips-sheet-title');
  assert.ok((await active(page)).includes('globe-plane'), `focus restored, got ${await active(page)}`);

  // Persistent TripsSheet: expand via handle, read-only rows, picking a row opens FlightSheet, Escape returns to TripsSheet.
  const tripsHandle = page.locator('.bottom-sheet-handle');
  await tripsHandle.click();
  await page.waitForSelector('.bottom-sheet[data-snap="half"] #trips-sheet-title');
  await tripsHandle.click();
  await page.waitForSelector('.bottom-sheet[data-snap="open"] #trips-sheet-title');
  assert.equal(await page.locator('#trips-sheet-title').textContent(), 'Trajets');
  assert.equal(await page.locator('.bottom-sheet .flight-row').count(), 12);
  assert.equal(await page.locator('.bottom-sheet .icon-btn[aria-label^="Supprimer"]').count(), 0, 'read-only rows');
  await page.locator('.bottom-sheet .flight-row-main', { hasText: 'AF1234' }).click();
  await page.waitForSelector('#flight-sheet-title');
  assert.equal(await page.locator('.bottom-sheet').count(), 1);
  await page.keyboard.press('Escape');
  await page.waitForSelector('#flight-sheet-title', { state: 'detached' });
  await page.waitForSelector('.bottom-sheet[data-snap="peek"] #trips-sheet-title');

  // Persistent TripsSheet: Escape collapses from half/open back to peek and moves focus to handle.
  await tripsHandle.click();
  await page.waitForSelector('.bottom-sheet[data-snap="half"] #trips-sheet-title');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.bottom-sheet[data-snap="peek"] #trips-sheet-title');
  assert.ok(
    (await active(page)).includes('bottom-sheet-handle'),
    `TripsSheet Escape focuses handle, got ${await active(page)}`,
  );

  // Map stays usable while persistent TripsSheet is at half (aria-modal=false): canvas still receives pointer events.
  await tripsHandle.click();
  await page.waitForSelector('.bottom-sheet[data-snap="half"] #trips-sheet-title');
  const hit = await page.evaluate<boolean>(`document.elementFromPoint(195, 150)?.closest('.globe-canvas') !== null`);
  assert.equal(hit, true, 'map receives pointer events above the half sheet');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.bottom-sheet[data-snap="peek"] #trips-sheet-title');

  // Floating 44px globe controls: Recenter & Year filter pill.
  const recenterBtn = page.getByRole('button', { name: 'Recentrer le globe' });
  const recenterBox = await recenterBtn.boundingBox();
  assert.ok(recenterBox && recenterBox.width >= 44 && recenterBox.height >= 44, 'recenter control >= 44px');
  await recenterBtn.click();

  const yearBtn = page.getByRole('button', { name: /Filtrer par année/ });
  const yearBox = await yearBtn.boundingBox();
  assert.ok(yearBox && yearBox.width >= 44 && yearBox.height >= 44, 'year filter control >= 44px');
  await yearBtn.click();
  await page.waitForSelector('#globe-year-popover');
  await page.locator('#globe-year-popover').getByRole('button', { name: '2026' }).click();
  await page.waitForSelector('#globe-year-popover', { state: 'detached' });
  const activeYearBtn = page.getByRole('button', { name: /2026/ });
  assert.ok((await activeYearBtn.getAttribute('class'))?.includes('globe-fab--active'));
  await activeYearBtn.click();
  await page.locator('#globe-year-popover').getByRole('button', { name: 'Tous' }).click();
  await page.waitForSelector('#globe-year-popover', { state: 'detached' });
  assert.equal(await page.getByRole('button', { name: /Filtrer par année/ }).count(), 1);

  // Trigger gone from the DOM: focus falls back to the globe stage (documented), never to <body>.
  await page.locator('.globe-plane').focus();
  await page.keyboard.press('Enter');
  await page.waitForSelector('.bottom-sheet[data-snap="peek"] #flight-sheet-title');
  await page.evaluate(`document.querySelector('.globe-plane').remove()`);
  await page.keyboard.press('Escape');
  await page.waitForSelector('#flight-sheet-title', { state: 'detached' });
  assert.ok((await active(page)).includes('globe-stage'), `fallback focus, got ${await active(page)}`);

  assert.deepEqual(errors, []);
  assert.deepEqual(await page.evaluate<string[]>('window.__csp'), [], 'zero CSP violations');
  await ctx.close();
  process.stdout.write(
    'PASS e2e (sheet): 3-detent keyboard/drag, focus, rotation, progress, reduced motion, persistent trips, globe controls\n',
  );
}

async function widthSuite(browser: import('playwright').Browser, srv: Server): Promise<void> {
  for (const width of [375, 390]) {
    const ctx = await newContext(browser, srv, { reducedMotion: 'reduce', width });
    const page = await openGlobe(ctx, srv);
    await page.locator('.globe-plane').click();
    await page.waitForSelector('.bottom-sheet[data-snap="peek"] #flight-sheet-title');
    await page.locator('.bottom-sheet-handle').click();
    await page.waitForSelector('.bottom-sheet[data-snap="half"] #flight-sheet-title');
    await page.locator('.bottom-sheet-handle').click();
    await page.waitForSelector('.bottom-sheet[data-snap="open"] #flight-sheet-title');
    for (const open of ['flight', 'trips']) {
      if (open === 'trips') {
        await page.getByRole('button', { name: 'Fermer' }).click();
        await page.waitForSelector('.bottom-sheet[data-snap="peek"] #trips-sheet-title');
        await page.locator('.bottom-sheet-handle').click();
        await page.waitForSelector('.bottom-sheet[data-snap="half"] #trips-sheet-title');
        await page.locator('.bottom-sheet-handle').click();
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
  await page.waitForSelector('.bottom-sheet[data-snap="peek"] #flight-sheet-title');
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
 * WebKit: persistent TripsSheet expanded by keyboard (3 detents), Escape collapses to peek, focus restored,
 * reduced motion, 375/390 px, zero CSP violation. With WebGL, also the plane button.
 * Opt-out for hosts without WebKit libraries: FLAPS_E2E_SKIP_WEBKIT=1.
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

      // Persistent TripsSheet, keyboard only (peek -> half -> open -> Escape -> peek).
      await page.waitForSelector('.bottom-sheet[data-snap="peek"] #trips-sheet-title');
      await page.locator('.bottom-sheet-handle').focus();
      await page.keyboard.press('Enter');
      await page.waitForSelector('.bottom-sheet[data-snap="half"] #trips-sheet-title');
      await page.keyboard.press('Enter');
      await page.waitForSelector('.bottom-sheet[data-snap="open"] #trips-sheet-title');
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
      await page.waitForSelector('.bottom-sheet[data-snap="peek"] #trips-sheet-title');
      assert.ok(
        (await active(page)).includes('bottom-sheet-handle'),
        `WebKit ${width}: focus restored on sheet handle`,
      );

      if (webgl) {
        await waitForExpr(page, `document.querySelectorAll('.globe-plane').length === 1`);
        await page.locator('.globe-plane').focus();
        await page.keyboard.press('Enter');
        await page.waitForSelector('.bottom-sheet[data-snap="peek"] #flight-sheet-title');
        assert.equal(await active(page), 'flight-sheet-title', `WebKit ${width}: focus on the flight title`);
        await page.keyboard.press('Escape');
        await page.waitForSelector('#flight-sheet-title', { state: 'detached' });
        assert.ok((await active(page)).includes('globe-plane'), `WebKit ${width}: focus restored on the plane`);
      }

      assert.deepEqual(await page.evaluate<string[]>('window.__csp'), [], `WebKit ${width}: CSP violations`);
      assert.deepEqual(errors, [], `WebKit ${width}: page errors`);
      await ctx.close();
      process.stdout.write(
        `PASS e2e (sheet, WebKit ${width}px, WebGL=${webgl ? 1 : 0}): 3-detent TripsSheet by keyboard, Escape, focus restored, reduced motion, no overflow, 0 CSP violation${webgl ? ', plane' : ''}\n`,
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
