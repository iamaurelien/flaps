import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright';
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

interface DomA11ySnapshot {
  lang: string;
  title: string;
  mainCount: number;
  h1Count: number;
  headings: number[];
  badDlOrder: number;
  unnamedInteractive: string[];
  smallTouchTargets: string[];
  smallInputs: string[];
  overflow: boolean;
}

const AUDIT_SCRIPT = `(() => {
  const headings = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')]
    .filter((el) => el.offsetParent !== null)
    .map((el) => Number(el.tagName.slice(1)));
  let badDlOrder = 0;
  for (const dl of document.querySelectorAll('dl')) {
    for (const child of dl.children) {
      if (child.tagName === 'DIV') {
        const tags = [...child.children].map((c) => c.tagName);
        const dtIdx = tags.indexOf('DT');
        const ddIdx = tags.indexOf('DD');
        if (dtIdx !== -1 && ddIdx !== -1 && dtIdx > ddIdx) badDlOrder++;
      }
    }
  }
  const unnamedInteractive = [];
  const smallTouchTargets = [];
  for (const el of document.querySelectorAll('button, a[href], input:not([type="hidden"]), textarea, select')) {
    if (el.closest('[inert]') || el.classList.contains('sr-only') || el.classList.contains('skip-link')) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    const label = (
      el.getAttribute('aria-label') ||
      el.getAttribute('aria-labelledby') ||
      el.textContent ||
      (el.id && document.querySelector('label[for="' + el.id + '"]')?.textContent) ||
      el.closest('label')?.textContent ||
      ''
    ).trim();
    if (!label) unnamedInteractive.push(el.tagName + '.' + el.className);
    if (!el.closest('.globe-credit') && rect.height < 43.5) {
      smallTouchTargets.push(el.tagName + '.' + el.className + ':' + Math.round(rect.height));
    }
  }
  const smallInputs = [];
  for (const el of document.querySelectorAll('input, textarea, select')) {
    if (el.classList.contains('sr-only') || el.offsetParent === null) continue;
    const fs = Number.parseFloat(getComputedStyle(el).fontSize);
    if (fs < 16) smallInputs.push((el.id || el.name || el.tagName) + ':' + fs);
  }
  return {
    lang: document.documentElement.lang,
    title: document.title,
    mainCount: document.querySelectorAll('main').length,
    h1Count: document.querySelectorAll('h1').length,
    headings,
    badDlOrder,
    unnamedInteractive,
    smallTouchTargets,
    smallInputs,
    overflow: document.documentElement.scrollWidth > window.innerWidth,
  };
})()`;

async function assertScreenA11y(page: Page, screen: string, expectedLang: 'fr' | 'es'): Promise<void> {
  const snap = await page.evaluate<DomA11ySnapshot>(AUDIT_SCRIPT);
  assert.equal(snap.lang, expectedLang, `${screen}: <html lang>`);
  assert.ok(snap.title.includes('Flaps'), `${screen}: document.title="${snap.title}"`);
  assert.equal(snap.mainCount, 1, `${screen}: exactly one <main>`);
  assert.equal(snap.h1Count, 1, `${screen}: exactly one <h1>`);
  for (let i = 1; i < snap.headings.length; i++) {
    const prev = snap.headings[i - 1] ?? 1;
    const cur = snap.headings[i] ?? 1;
    assert.ok(cur <= prev + 1, `${screen}: skipped heading level ${snap.headings.join(' -> ')}`);
  }
  assert.equal(snap.badDlOrder, 0, `${screen}: <dt> must precede <dd>`);
  assert.deepEqual(snap.unnamedInteractive, [], `${screen}: unnamed interactive controls`);
  assert.deepEqual(snap.smallTouchTargets, [], `${screen}: touch targets < 44px`);
  assert.deepEqual(snap.smallInputs, [], `${screen}: inputs with font-size < 16px (iOS zoom)`);
  assert.equal(snap.overflow, false, `${screen}: horizontal overflow`);
}

async function main(): Promise<void> {
  const browser = await chromium.launch({ headless: true, args: CHROMIUM_ARGS });
  const srv = await startTestServer(true);
  try {
    // 1. Audit unauthenticated AuthScreen
    const unauthCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      reducedMotion: 'reduce',
      serviceWorkers: 'block', // l'installation du SW peut recharger la page en pleine mesure (flake « Execution context was destroyed »)
    });
    const unauthPage = await unauthCtx.newPage();
    await unauthPage.goto(`${srv.url}/`, { waitUntil: 'networkidle' });
    await unauthPage.waitForSelector('h1');
    await assertScreenA11y(unauthPage, 'auth-fr', 'fr');
    await unauthCtx.close();

    // 2. Audit all authenticated screens in FR, including focus trap in BottomSheet & past tab heading order
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      reducedMotion: 'reduce',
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
    const page = await ctx.newPage();
    await page.clock.setFixedTime(NOW_MS);

    await page.goto(`${srv.url}/#/flights`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.flight-list');
    await assertScreenA11y(page, 'flights-upcoming-fr', 'fr');

    // Past tab must not skip heading levels (h1 -> h2, not h1 -> h3)
    await page.getByRole('button', { name: /Passés/ }).click();
    await page.waitForSelector('.flight-list');
    await assertScreenA11y(page, 'flights-past-fr', 'fr');

    // Skip link focuses #main-content
    await page.locator('.skip-link').focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate<string>('document.activeElement?.id ?? ""'), 'main-content');

    // AddFlight & BoardingPass
    await page.goto(`${srv.url}/#/flights/new`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#flightNumber');
    await assertScreenA11y(page, 'add-flight-fr', 'fr');

    await page.goto(`${srv.url}/#/flights/bcbp`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#bcbp-text');
    await assertScreenA11y(page, 'boarding-pass-fr', 'fr');

    // Passport: closed cover first, then the opened document (SVG title/desc + valid <dl> order, keyboard focus)
    await page.goto(`${srv.url}/#/passport`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.pp-cover-front');
    await assertScreenA11y(page, 'passport-closed-fr', 'fr');
    await page.locator('.pp-cover-front').focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector('.pp-stats', { state: 'visible' });
    await assertScreenA11y(page, 'passport-fr', 'fr');
    assert.ok((await page.locator('svg.pp-map title').textContent())?.includes('2026'));
    assert.ok((await page.locator('svg.pp-map desc').textContent())?.includes('5 vols'));

    // Passport Bento Stats & Records tab
    await page.getByRole('button', { name: 'Stats' }).click();
    await page.waitForSelector('.bento-grid');
    await assertScreenA11y(page, 'passport-stats-fr', 'fr');

    // Globe + sr-only summary + BottomSheet Tab focus trap
    await page.goto(`${srv.url}/#/globe`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-globe-status="ready"][data-globe-arcs="11"]', { timeout: 15_000 });
    await waitForExpr(page, `document.querySelectorAll('.globe-plane').length === 1`);
    await assertScreenA11y(page, 'globe-fr', 'fr');
    assert.ok((await page.locator('.globe-stage > p.sr-only').textContent())?.includes('11 trajets'));

    // Expand persistent TripsSheet and verify Tab/Shift+Tab stays trapped inside the expanded sheet
    await page.waitForSelector('.bottom-sheet[data-snap="peek"] #trips-sheet-title');
    await page.locator('.bottom-sheet-handle').click();
    await page.waitForSelector('.bottom-sheet[data-snap="half"] #trips-sheet-title');
    await page.locator('#trips-sheet-title').focus();
    await page.keyboard.press('Shift+Tab');
    assert.equal(
      await page.evaluate<boolean>(
        'Boolean(document.querySelector(".bottom-sheet")?.contains(document.activeElement))',
      ),
      true,
      'Shift+Tab from title wraps inside sheet',
    );
    await page.keyboard.press('Tab');
    assert.equal(
      await page.evaluate<boolean>('document.activeElement?.classList.contains("bottom-sheet-handle")'),
      true,
      'Tab from last focusable wraps to handle inside sheet',
    );
    await page.keyboard.press('Escape');
    await page.waitForSelector('.bottom-sheet[data-snap="peek"] #trips-sheet-title');

    // Settings: switch language to Spanish and verify live UI, persistence, formats, and a11y
    await page.goto(`${srv.url}/#/settings`, { waitUntil: 'networkidle' });
    await page.waitForSelector('h1');
    await assertScreenA11y(page, 'settings-fr', 'fr');

    await page.locator('label.segmented-option', { hasText: 'Español' }).click();
    await waitForExpr(page, `document.documentElement.lang === 'es'`);
    await assertScreenA11y(page, 'settings-es', 'es');
    assert.equal(await page.locator('h1').textContent(), 'Ajustes');
    assert.deepEqual(await page.locator('.tabbar-link span').allTextContents(), [
      'Vuelos',
      'Globo',
      'Pasaporte',
      'Ajustes',
    ]);

    // Persist Spanish across reload and verify Flights + Passport in Spanish at 375px
    await page.setViewportSize({ width: 375, height: 844 });
    await page.reload({ waitUntil: 'networkidle' });
    assert.equal(await page.evaluate<string>('document.documentElement.lang'), 'es');

    await page.getByRole('link', { name: 'Vuelos' }).click();
    await page.waitForSelector('.flight-list');
    await assertScreenA11y(page, 'flights-es-375', 'es');
    assert.ok((await page.locator('#main-content').textContent())?.includes('Cancelado'));

    await page.getByRole('link', { name: 'Pasaporte' }).click();
    await page.waitForSelector('.pp-stats', { state: 'visible' }); // ouvert d'emblée : l'état est mémorisé
    await assertScreenA11y(page, 'passport-es-375', 'es');
    const esStats = await page.locator('.pp-stat-value').allTextContents();
    assert.equal(esStats[2]?.trim(), '47 h 08 min');
    assert.ok((await page.locator('svg.pp-map desc').textContent())?.includes('5 vuelos'));
    assert.equal(await page.locator('.pp-cover-front').isVisible(), false);
    assert.equal(await page.locator('#pp-doc-title').innerText(), 'PASSEPORT · PASSPORT · PASAPORTE');
    assert.equal(await page.locator('.pp-head .sf').getAttribute('aria-label'), '5 vuelos en el pasaporte');
    assert.equal(await page.locator('.pp-flag').first().getAttribute('title'), 'Australia');
    assert.deepEqual(await page.locator('.pp-stat .pp-label').allTextContents(), [
      'Vuelos',
      'Distancia',
      'Tiempo de vuelo',
      'Países',
    ]);
    assert.match(await page.locator('.pp-identity').innerText(), /10 JUN\.? 2026/);
    assert.equal(await page.locator('a[href="/api/passport.ics"]').getAttribute('download'), 'flaps-vuelos.ics');

    await ctx.close();
    process.stdout.write(
      'PASS e2e (a11y + FR/ES): landmarks, headings, dl order, touch targets, focus trap, FR/ES switch\n',
    );
  } finally {
    await browser.close();
    await srv.close();
  }
}

await main();
