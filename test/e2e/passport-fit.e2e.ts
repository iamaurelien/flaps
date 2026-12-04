import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { type Browser, chromium, type Page } from 'playwright';
import { startTestServer } from './flights.e2e.ts';

/**
 * Passeport ouvert : la page intérieure tient sur un écran, sans défilement (iPhone Pro Max dans Safari avec barres,
 * PWA installée, 390×700), sans rognage ni chevauchement avec la barre d'onglets. En dessous de 700 px le défilement
 * est permis, mais rien n'est coupé ni superposé. Le passeport est ouvert d'office (mémoire `flaps:passport-open`).
 */

/** `FLAPS_PASSPORT_SHOTS=1` : écrit aussi les captures par viewport dans docs/screenshots/passport. */
const SHOTS_DIR = process.env.FLAPS_PASSPORT_SHOTS ? resolve('docs/screenshots/passport') : null;
const FIXED_NOW = Date.parse('2026-06-15T12:00:00.000Z');
const LONG_NAME = 'MARÍA DEL CARMEN FERNÁNDEZ';

type Server = Awaited<ReturnType<typeof startTestServer>>;

interface Options {
  width: number;
  height: number;
  locale?: 'fr' | 'es';
  theme?: 'light' | 'dark';
  reducedMotion?: 'reduce' | 'no-preference';
  name?: string;
}

interface Rect {
  top: number;
  bottom: number;
  height: number;
}

async function open(browser: Browser, server: Server, o: Options): Promise<{ page: Page; close: () => Promise<void> }> {
  const ctx = await browser.newContext({
    viewport: { width: o.width, height: o.height },
    colorScheme: o.theme ?? 'dark',
    reducedMotion: o.reducedMotion ?? 'reduce',
    serviceWorkers: 'block',
  });
  await ctx.addInitScript(
    `localStorage.setItem('flaps:passport-open','1'); localStorage.setItem('flaps:locale','${o.locale ?? 'fr'}'); localStorage.setItem('flaps:theme','${o.theme ?? 'dark'}');`,
  );
  await ctx.addCookies([{ name: server.cookieName, value: server.cookieValue, url: server.url }]);
  const page = await ctx.newPage();
  if (o.name) {
    await page.route('**/api/me', async (route) => {
      const res = await route.fetch();
      const json = (await res.json()) as { user: { displayName: string } };
      json.user.displayName = o.name ?? '';
      await route.fulfill({ response: res, json });
    });
  }
  await page.clock.setFixedTime(FIXED_NOW);
  await page.goto(`${server.url}/#/passport`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.pp-body');
  await page.evaluate('document.fonts.ready');
  return { page, close: () => ctx.close() };
}

const BLOCKS = ['.pp-head', '.pp-identity', '.pp-stats', '.pp-mapblock', '.pp-strip', '.pp-mrz'] as const;

async function rects(page: Page, selectors: readonly string[]): Promise<Record<string, Rect>> {
  return page.evaluate<Record<string, Rect>, readonly string[]>((sels) => {
    const out: Record<string, Rect> = {};
    for (const s of sels) {
      const el = document.querySelector(s);
      if (!el) continue;
      const b = el.getBoundingClientRect();
      out[s] = { top: b.top, bottom: b.bottom, height: b.height };
    }
    return out;
  }, selectors);
}

/** Rien n'est coupé, rien ne se superpose, la page reste au-dessus de la barre d'onglets. */
async function assertIntact(page: Page, label: string, o: { fits: boolean; narrow?: boolean }): Promise<void> {
  if (!o.fits) await page.evaluate('window.scrollTo(0, document.documentElement.scrollHeight)');
  const r = await rects(page, [...BLOCKS, '.pp-page', '.pp-mapbox', '.pp-notes', '.tabbar']);
  const tabbar = r['.tabbar'];
  const pageRect = r['.pp-page'];
  assert.ok(tabbar && pageRect, `${label}: page et barre d'onglets présentes`);
  assert.ok(
    pageRect.bottom <= tabbar.top + 0.5,
    `${label}: page (${pageRect.bottom}) au-dessus des onglets (${tabbar.top})`,
  );

  let prevBottom = -Infinity;
  for (const sel of BLOCKS) {
    const b = r[sel];
    assert.ok(b, `${label}: ${sel} présent`);
    assert.ok(b.top >= prevBottom - 0.5, `${label}: ${sel} chevauche le bloc précédent (${b.top} < ${prevBottom})`);
    assert.ok(b.top >= pageRect.top - 0.5 && b.bottom <= pageRect.bottom + 0.5, `${label}: ${sel} sort de la page`);
    prevBottom = b.bottom;
  }
  const map = r['.pp-mapbox'];
  assert.ok(map && map.height >= 139.5, `${label}: carte ≥ 140 px (${map?.height})`);
  assert.ok(map.height <= 360.5, `${label}: carte ≤ 360 px (${map.height})`);
  // les notes (présentes seulement s'il y a des vols hors totaux) ne prennent jamais plus de 16 px ;
  // sous ~300 px de large elles peuvent passer à la ligne plutôt que d'être rognées
  const notes = r['.pp-notes'];
  if (notes && !o.narrow) assert.ok(notes.height <= 16.5, `${label}: notes ≤ 16 px (${notes.height})`);

  // texte jamais tronqué ni débordant, cibles tactiles ≥ 44 px
  const bad = await page.evaluate<string[]>(`(() => {
    const out = [];
    for (const s of ['.pp-head', '.pp-identity', '.pp-stats', '.pp-notes', '.pp-name', '.pp-year', '.pp-mrz span']) {
      for (const el of document.querySelectorAll(s)) {
        if (el.scrollWidth > el.clientWidth + 1) out.push(s + ' déborde ' + el.scrollWidth + '>' + el.clientWidth);
        if (getComputedStyle(el).textOverflow !== 'clip') out.push(s + ' text-overflow');
      }
    }
    // aucun élément (hors bande défilante, volontairement défilable) ne sort de la page ni ne déborde de sa boîte
    const pageBox = document.querySelector('.pp-page').getBoundingClientRect();
    for (const el of document.querySelectorAll('.pp-body *')) {
      if (el.closest('.pp-strip, .sr-only, svg, .pp-mrz') || el.classList.contains('sr-only')) continue;
      const b = el.getBoundingClientRect();
      if (b.width === 0 && b.height === 0) continue;
      if (b.left < pageBox.left - 0.5 || b.right > pageBox.right + 0.5) out.push(el.className + ' hors page ' + Math.round(b.left) + '..' + Math.round(b.right));
      if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== 'inline') out.push(el.className + ' rogné ' + el.scrollWidth + '>' + el.clientWidth);
    }
    // MRZ : le texte réel garde une marge dans la bande (pas d'égalité)
    for (const span of document.querySelectorAll('.pp-mrz span')) {
      const range = document.createRange();
      range.selectNodeContents(span);
      const w = range.getBoundingClientRect().width;
      const room = document.querySelector('.pp-mrz').clientWidth - 24;
      if (w > room - 4) out.push('MRZ sans marge ' + Math.round(w) + ' pour ' + room);
    }
    for (const el of document.querySelectorAll('.pp-act, .pp-year-btn')) {
      const b = el.getBoundingClientRect();
      if (b.width < 43.5 || b.height < 43.5) out.push(el.className + ' cible ' + b.width + 'x' + b.height);
    }
    return out;
  })()`);
  assert.deepEqual(bad, [], `${label}: ${bad.join(' ; ')}`);
}

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS_DIR) return;
  mkdirSync(SHOTS_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOTS_DIR, name) });
}

async function assertNoScroll(page: Page, label: string): Promise<void> {
  const m = await page.evaluate<{ sh: number; ih: number; sw: number; iw: number }>(
    `({ sh: document.documentElement.scrollHeight, ih: window.innerHeight, sw: document.documentElement.scrollWidth, iw: window.innerWidth })`,
  );
  assert.ok(m.sh <= m.ih, `${label}: scrollHeight ${m.sh} > innerHeight ${m.ih} (défilement vertical)`);
  assert.ok(m.sw <= m.iw, `${label}: débordement horizontal ${m.sw} > ${m.iw}`);
}

async function main(): Promise<void> {
  const browser = await chromium.launch({ headless: true, args: ['--disable-dev-shm-usage', '--disable-gpu'] });
  const server = await startTestServer(true);
  const empty = await startTestServer(false);
  // `/api/auth/*` est limité à 20 requêtes / 5 min : un serveur par groupe de cas évite d'y buter
  const narrowServer = await startTestServer(true);
  try {
    const FIT: Array<[number, number]> = [
      [430, 740], // Safari iPhone Pro Max, barres visibles
      [430, 932], // PWA installée
      [390, 700],
    ];
    for (const [width, height] of FIT) {
      for (const locale of ['fr', 'es'] as const) {
        for (const theme of ['dark', 'light'] as const) {
          const label = `${width}×${height} ${locale} ${theme}`;
          const { page, close } = await open(browser, server, { width, height, locale, theme });
          await assertNoScroll(page, label);
          await assertIntact(page, label, { fits: true });
          if (locale === 'fr' && theme === 'dark') await shot(page, `passeport-ouvert-${width}x${height}.png`);
          if (locale === 'fr' && theme === 'light' && height === 740)
            await shot(page, `passeport-ouvert-clair-${width}x${height}.png`);
          await close();
        }
      }
      // nom long (espagnol, plus long) et mouvement réduit désactivé
      const label = `${width}×${height} es nom long`;
      const long = await open(browser, server, {
        width,
        height,
        locale: 'es',
        name: LONG_NAME,
        reducedMotion: 'no-preference',
      });
      assert.equal(await long.page.locator('.pp-name').textContent(), LONG_NAME);
      await assertNoScroll(long.page, label);
      await assertIntact(long.page, label, { fits: true });
      if (height === 700) await shot(long.page, `pasaporte-abierto-nombre-largo-${width}x${height}.png`);
      await long.close();

      // état vide : rien à rogner, pas de défilement
      const e = await open(browser, empty, { width, height });
      await e.page.waitForSelector('.pp-empty');
      await assertNoScroll(e.page, `${width}×${height} vide`);
      await e.close();
    }

    // petit iPhone : le défilement est permis, jamais de coupe ni de superposition
    for (const locale of ['fr', 'es'] as const) {
      const label = `390×600 ${locale}`;
      const small = await open(browser, server, { width: 390, height: 600, locale });
      assert.ok(
        await small.page.evaluate<boolean>(`document.documentElement.scrollWidth <= window.innerWidth`),
        `${label}: pas de défilement horizontal`,
      );
      await assertIntact(small.page, label, { fits: false });
      await small.close();
    }

    // très étroit (petits écrans, zoom navigateur 150 %) : pas de rognage horizontal, défilement vertical permis
    for (const [width, height] of [
      [320, 568],
      [287, 493],
      [260, 563],
    ] as const) {
      for (const locale of ['fr', 'es'] as const) {
        const label = `${width}×${height} ${locale}`;
        const narrow = await open(browser, narrowServer, { width, height, locale, name: LONG_NAME });
        assert.ok(
          await narrow.page.evaluate<boolean>(`document.documentElement.scrollWidth <= window.innerWidth`),
          `${label}: pas de défilement horizontal`,
        );
        await assertIntact(narrow.page, label, { fits: false, narrow: true });
        await narrow.close();
      }
    }

    console.log('passport fit e2e OK');
  } finally {
    await browser.close();
    await server.close();
    await empty.close();
    await narrowServer.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
