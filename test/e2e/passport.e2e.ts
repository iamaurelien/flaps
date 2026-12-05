import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { type BrowserContext, chromium, type Page } from 'playwright';
import { startTestServer } from './flights.e2e.ts';
import { waitForExpr } from './poll.ts';

/**
 * Écran Passeport (refonte « document de voyage ») : couverture fermée au départ, ouverture au clic et au clavier,
 * mémorisation, page intérieure (identité, statistiques, drapeaux, carte avec continents, MRZ), partage PNG,
 * export iCal, reduced-motion, thèmes. `FLAPS_PASSPORT_SHOTS=1` écrit aussi les captures dans docs/screenshots/passport.
 */

const SHOTS_DIR = process.env.FLAPS_PASSPORT_SHOTS ? resolve('docs/screenshots/passport') : null;
const FIXED_NOW = Date.parse('2026-06-15T12:00:00.000Z');

type Server = Awaited<ReturnType<typeof startTestServer>>;

async function newPage(
  browser: Awaited<ReturnType<typeof chromium.launch>>,
  server: Server,
  options: { reducedMotion?: 'reduce' | 'no-preference'; width?: number; init?: string; theme?: 'light' | 'dark' } = {},
): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    viewport: { width: options.width ?? 390, height: 844 },
    reducedMotion: options.reducedMotion ?? 'no-preference',
    colorScheme: options.theme ?? 'dark',
    acceptDownloads: true,
    serviceWorkers: 'block',
  });
  // partage natif indisponible en headless : on force le repli téléchargement après la génération
  await ctx.addInitScript(`Object.defineProperty(navigator, 'canShare', { value: () => false, configurable: true });`);
  if (options.init) await ctx.addInitScript(options.init);
  await ctx.addCookies([{ name: server.cookieName, value: server.cookieValue, url: server.url }]);
  const page = await ctx.newPage();
  await page.clock.setFixedTime(FIXED_NOW);
  return { ctx, page };
}

function pngSize(buf: Buffer): { width: number; height: number } {
  assert.equal(buf.subarray(1, 4).toString('latin1'), 'PNG', 'signature PNG');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

async function shot(page: Page, name: string, full = false): Promise<void> {
  if (!SHOTS_DIR) return;
  mkdirSync(SHOTS_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOTS_DIR, name), fullPage: full });
}

function luminance(rgb: string): number {
  const m = rgb
    .match(/\d+(\.\d+)?/g)
    ?.slice(0, 3)
    .map(Number) ?? [0, 0, 0];
  const [r, g, b] = m.map((c) => {
    const s = (c ?? 0) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string) => {
  const [la, lb] = [luminance(a), luminance(b)];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};

async function main(): Promise<void> {
  const browser = await chromium.launch({ headless: true, args: ['--disable-dev-shm-usage', '--disable-gpu'] });
  const server = await startTestServer(true);
  try {
    // ── 1. Couverture fermée au premier chargement ─────────────────────────
    const { ctx, page } = await newPage(browser, server);
    await page.goto(`${server.url}/#/passport`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.pp-cover-front');
    assert.ok(await page.locator('.pp-cover-front').isVisible(), 'couverture visible');
    assert.equal(await page.locator('.pp-page').isVisible(), false, 'page intérieure masquée tant que fermée');
    assert.equal(
      await page.locator('.pp-page').getAttribute('inert'),
      '',
      'page intérieure inerte (pas de focus caché)',
    );
    assert.match(await page.title(), /^Passeport — Flaps$/);
    assert.equal(await page.locator('.tabbar-link[aria-current="page"] span').textContent(), 'Passeport');
    assert.equal(await page.locator('h1').count(), 1);
    assert.equal(
      await page.locator('.pp-cover-front').getAttribute('aria-label'),
      'Ouvrir le passeport de Pilote',
      'nom accessible de la couverture',
    );
    assert.equal(await page.locator('.pp-cover-front').getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('.pp-cover-title').textContent(), 'PASSEPORT');
    assert.equal(await page.locator('.pp-cover-name').textContent(), 'Pilote');
    assert.match((await page.locator('.pp-cover-tag').textContent()) ?? '', /FLAPS · CARNET DE VOL/);
    const cover = await page.locator('.pp-cover-front').boundingBox();
    assert.ok(
      cover && Math.abs(cover.height / cover.width - 1.4) < 0.03,
      `ratio couverture ${cover?.height}/${cover?.width}`,
    );
    assert.equal(await page.evaluate<boolean>(`localStorage.getItem('flaps:passport-open') === null`), true);
    await shot(page, 'passeport-ferme.png');

    // ── 2. Ouverture au clic : rotation 3D, focus sur le titre, état mémorisé ──
    // la transition de transform est observée par événement (pas par échantillonnage à 160 ms, sensible à la charge)
    await page.evaluate(
      `window.__runs = []; document.querySelector('.pp-cover').addEventListener('transitionrun', (e) => window.__runs.push(e.propertyName));`,
    );
    await page.locator('.pp-cover-front').click();
    await page.waitForTimeout(160);
    assert.equal(
      await page.evaluate<string>(`getComputedStyle(document.querySelector('.pp-cover')).transformStyle`),
      'preserve-3d',
    );
    assert.notEqual(
      await page.evaluate<string>(`getComputedStyle(document.querySelector('.pp-book')).perspective`),
      'none',
    );
    await shot(page, 'passeport-ouverture.png');
    await waitForExpr(page, `getComputedStyle(document.querySelector('.pp-cover')).visibility === 'hidden'`);
    assert.ok((await page.evaluate<string[]>('window.__runs')).includes('transform'), 'transition de transform lancée');
    const endTransform = await page.evaluate<string>(`getComputedStyle(document.querySelector('.pp-cover')).transform`);
    const m11 = Number(endTransform.match(/^matrix3d\(([-\d.e]+),/)?.[1]);
    assert.ok(m11 < -0.9, `couverture pivotée de ~168° autour de Y : ${endTransform}`);
    assert.ok(await page.locator('.pp-page').isVisible(), 'page intérieure visible');
    assert.equal(await page.locator('.pp-page').getAttribute('inert'), null);
    await waitForExpr(page, `document.activeElement?.id === 'pp-doc-title'`);
    assert.equal(await page.evaluate<string>(`localStorage.getItem('flaps:passport-open')`), '1');
    await page.waitForSelector('.pp-stats');

    // ── 3. Document : accessibilité de structure et identité ──────────────
    assert.equal(await page.locator('article.pp-page').getAttribute('aria-labelledby'), 'pp-doc-title');
    assert.equal(await page.locator('section.pp').getAttribute('aria-labelledby'), 'pp-title');
    assert.equal(await page.locator('#pp-doc-title').innerText(), 'PASSEPORT · PASSPORT · PASAPORTE');
    const identity = await page.evaluate<Record<string, string>>(
      `Object.fromEntries([...document.querySelectorAll('.pp-identity .pp-field')].map((f) => [f.querySelector('dt').textContent, f.querySelector('dd').textContent.trim()]))`,
    );
    assert.equal(identity.Nom, 'Pilote');
    const docNumber = identity['N° du document'] ?? '';
    assert.match(docNumber, /^FL[A-Z0-9]{7}$/, `numéro décoratif: ${docNumber}`);
    assert.match(identity['Date d’émission'] ?? '', /^10 JUIN 2026$/, 'date d’émission = premier vol effectué');
    assert.match(identity.Domicile ?? '', /^[A-Z]{2} \S/, `domicile: ${identity.Domicile}`);
    const sealCountInFlap = await page.locator('.pp-head .sf').getAttribute('aria-label');
    assert.equal(sealCountInFlap, '5 vols au carnet');

    // ── 4. Statistiques de l'année (vols effectués seuls) ──────────────────
    const labels = await page.locator('.pp-stat .pp-label').allTextContents();
    assert.deepEqual(labels, ['Vols', 'Distance', 'Temps de vol', 'Pays'], 'quatre chiffres : vols, km, heures, pays');
    const values = (await page.locator('.pp-stat-value').allTextContents()).map((v) => v.trim());
    assert.equal(values[0], '5');
    assert.match(values[1] ?? '', /^35\s?186\s?km$/);
    assert.equal(values[2], '47 h 08');
    assert.equal(values[3], '6');
    const statTops = new Set(
      await page.evaluate<number[]>(
        `[...document.querySelectorAll('.pp-stat')].map((e) => Math.round(e.getBoundingClientRect().top))`,
      ),
    );
    assert.equal(statTops.size, 1, 'une seule rangée de statistiques');
    const notes = await page.locator('.pp-notes .pp-note').allTextContents();
    assert.ok(
      notes.some((n) => /1 vol en cours/.test(n)),
      `note actif: ${notes}`,
    );
    assert.ok(
      notes.some((n) => /1 vol annulé/.test(n)),
      `note annulé: ${notes}`,
    );
    // compagnies : code + nombre de vols en clair, le nom reste dans le libellé accessible
    const airlineChips = await page.evaluate<Array<{ text: string; label: string }>>(
      `[...document.querySelectorAll('.pp-chip')].map((e) => ({ text: e.textContent.trim(), label: e.getAttribute('aria-label') }))`,
    );
    assert.equal(airlineChips.length, 5);
    const qf = airlineChips.find((a) => a.text.startsWith('QF'));
    assert.deepEqual(qf, { text: 'QF×1', label: 'Qantas (QF), 1 vol' });
    assert.equal(await page.locator('.pp-footer').count(), 0, 'plus de pied de page');
    assert.equal(await page.locator('.pp-year-btn:disabled').count(), 2, 'une seule année : navigation désactivée');

    // ── 5. Drapeaux : un par pays, nom en clair, une seule ligne défilable ─
    const flags = page.locator('.pp-flag');
    assert.equal(await flags.count(), 6);
    const flagNames = await page.evaluate<string[]>(
      `[...document.querySelectorAll('.pp-flag')].map((e) => e.getAttribute('aria-label'))`,
    );
    assert.deepEqual(
      [...flagNames].sort(),
      ['Australie', 'Espagne', 'France', 'Royaume-Uni', 'Singapour', 'États-Unis'].sort(),
    );
    for (const el of await flags.all()) {
      assert.equal(await el.getAttribute('title'), await el.getAttribute('aria-label'));
      const text = ((await el.textContent()) ?? '').trim();
      const code = (await el.getAttribute('data-country')) ?? '';
      const emoji = String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
      assert.ok(text === emoji || text === code, `drapeau ${code}: "${text}"`);
    }
    const strip = await page.evaluate<{ wrap: string; overflowX: string }>(
      `(() => { const s = getComputedStyle(document.querySelector('.pp-strip')); return { wrap: s.flexWrap, overflowX: s.overflowX }; })()`,
    );
    assert.deepEqual(strip, { wrap: 'nowrap', overflowX: 'auto' });
    const yTops = new Set(
      await page.evaluate<number[]>(
        `[...document.querySelectorAll('.pp-flag')].map((e) => Math.round(e.getBoundingClientRect().top))`,
      ),
    );
    assert.equal(yTops.size, 1, 'tous les drapeaux sur une ligne');
    const stripBox = await page.locator('.pp-strip').boundingBox();
    assert.ok(
      stripBox && Math.abs(stripBox.height - 34) <= 2,
      `bande drapeaux + compagnies ≈ 34 px: ${stripBox?.height}`,
    );
    assert.equal(await page.locator('.pp-flag-names').count(), 0, 'pas de liste de noms en clair');

    // ── 6. Carte annuelle : continents, arcs, aéroports, étiquettes ────────
    const land = await page.locator('.pp-map-land').getAttribute('d');
    assert.ok(land && land.length > 5000, 'chemin des continents présent');
    assert.ok((land.match(/z/g) ?? []).length >= 50, 'au moins 50 masses terrestres');
    assert.equal(await page.locator('path.pp-map-land').count(), 1);
    assert.equal(await page.locator('.pp-map-arc').getAttribute('data-arc-count'), '5');
    assert.ok(((await page.locator('.pp-map-arc').getAttribute('d')) ?? '').startsWith('M'));
    assert.equal(await page.locator('.pp-map-dot').count(), 8);
    const labelCount = await page.locator('.pp-map-label').count();
    assert.ok(labelCount >= 5 && labelCount <= 8, `étiquettes IATA lisibles: ${labelCount}`);
    const label = await page.locator('svg.pp-map').getAttribute('aria-label');
    assert.ok(label?.includes('2026'));
    assert.ok((await page.locator('svg.pp-map desc').textContent())?.includes('5 vols'));
    assert.equal(await page.evaluate<boolean>(`document.querySelectorAll('svg.pp-map *').length < 60`), true);
    const landBox = await page.locator('.pp-map-land').boundingBox();
    const mapBox = await page.locator('svg.pp-map').boundingBox();
    assert.ok(landBox && mapBox && landBox.width > mapBox.width * 0.9, 'les continents couvrent la carte');
    assert.ok(mapBox.width >= 320, `carte lisible à 390 px: ${mapBox.width}`);

    // ── 7. Décor : généré par le code, peu de nœuds, micro-texte ───────────
    const decorNodes = await page.evaluate<number>(
      `document.querySelectorAll('.pp-decor, .pp-decor *, .pp-rosette, .pp-rosette *').length`,
    );
    assert.ok(decorNodes > 8 && decorNodes < 40, `nœuds du décor: ${decorNodes}`);
    assert.equal(await page.locator('.pp-decor pattern').count(), 5);
    assert.match((await page.locator('.pp-micro').textContent()) ?? '', /FLAPS · CARNET DE VOL/);
    assert.equal(await page.locator('.pp-decor').getAttribute('aria-hidden'), 'true');

    // ── 8. MRZ décorative : 2 × 44 caractères, jamais annoncée comme lisible ─
    const mrz = await page.locator('.pp-mrz span').allTextContents();
    assert.equal(mrz.length, 2);
    for (const line of mrz) assert.match(line, /^[A-Z0-9<]{44}$/, `ligne MRZ: ${line}`);
    assert.match(mrz[0] ?? '', /^P<[A-Z]{3}PILOTE<<</);
    assert.ok((mrz[1] ?? '').startsWith(docNumber), 'la ligne 2 reprend le numéro décoratif');
    assert.ok(/<2026</.test(mrz[1] ?? ''));
    assert.equal(await page.locator('.pp-mrz').getAttribute('aria-hidden'), 'true');
    assert.match(
      (await page.locator('.pp-mrz + p.sr-only').textContent()) ?? '',
      /décorative.*pas lisible par machine/,
    );
    const mrzFits = await page.evaluate<boolean>(
      `(() => { const m = document.querySelector('.pp-mrz'); return [...m.querySelectorAll('span')].every((s) => s.scrollWidth <= m.clientWidth); })()`,
    );
    assert.ok(mrzFits, 'la MRZ tient dans la largeur');

    // ── 9. Pas de défilement horizontal, contrastes de la carte ────────────
    const overflow = await page.evaluate<boolean>(`document.documentElement.scrollWidth > window.innerWidth`);
    assert.equal(overflow, false, 'overflow horizontal à 390 px');
    const colors = await page.evaluate<Record<string, string>>(`(() => {
      const c = (sel, prop) => getComputedStyle(document.querySelector(sel))[prop];
      return {
        ocean: c('.pp-map-ocean', 'fill'), land: c('.pp-map-land', 'fill'), coast: c('.pp-map-land', 'stroke'),
        arc: c('.pp-arc-stop-a', 'stopColor'), ink3: c('.pp-label', 'color'), paper: c('.pp-page', 'backgroundColor'),
        ink: c('.pp-stat-value', 'color'), gold: c('.pp-year-value', 'color'), ink2: c('.pp-note', 'color'),
      };
    })()`);
    assert.ok(contrast(colors.coast ?? '', colors.ocean ?? '') >= 3, 'liseré des continents contrasté sur la mer');
    assert.ok(contrast(colors.arc ?? '', colors.land ?? '') >= 3, 'arcs contrastés sur les continents');
    assert.ok(contrast(colors.arc ?? '', colors.ocean ?? '') >= 3, 'arcs contrastés sur la mer');
    for (const fg of ['ink', 'ink2', 'ink3', 'gold'] as const) {
      assert.ok(contrast(colors[fg] ?? '', colors.paper ?? '') >= 4.5, `texte ${fg} AA sur le papier`);
    }
    await shot(page, 'passeport-ouvert.png');
    await shot(page, 'passeport-ouvert-complet.png', true);

    // ── 10. Export iCal ────────────────────────────────────────────────────
    assert.equal(await page.locator('a[href="/api/passport.ics"]').getAttribute('href'), '/api/passport.ics');
    // actions dans la tête : icônes 44×44 avec libellé accessible, sans libellé visible
    for (const [cls, name] of [
      ['share', 'Partager la carte'],
      ['ics', /iCal/],
      ['close', 'Refermer le passeport'],
    ] as const) {
      const act = page.locator(`.pp-head .pp-act--${cls}`);
      const box = await act.boundingBox();
      assert.ok(box && box.width >= 44 && box.height >= 44, `action ${cls} ≥ 44×44: ${box?.width}×${box?.height}`);
      assert.equal(((await act.textContent()) ?? '').trim(), '', `action ${cls} sans libellé visible`);
      assert.ok(await act.getAttribute('title'), `action ${cls} a un title`);
      const aria = (await act.getAttribute('aria-label')) ?? '';
      assert.ok(typeof name === 'string' ? aria === name : name.test(aria), `aria-label ${cls}: ${aria}`);
    }
    const icsRes = await ctx.request.get(`${server.url}/api/passport.ics`);
    assert.equal(icsRes.status(), 200);
    assert.match(icsRes.headers()['content-type'] ?? '', /text\/calendar/);
    const ics = await icsRes.text();
    assert.equal(ics.match(/BEGIN:VEVENT/g)?.length, 12);
    assert.ok(ics.includes('DTSTART:20260615T092500Z'));
    assert.ok(ics.includes('DTEND:20260615T172500Z'));

    // ── 11. Partage : PNG non vide aux dimensions du poster ─────────────────
    const t0 = Date.now();
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 8000 }),
      page.locator('button.pp-act--share').click(),
    ]);
    const elapsedMs = Date.now() - t0;
    assert.ok(elapsedMs <= 3000, `génération image ${elapsedMs} ms > 3 s`);
    assert.equal(download.suggestedFilename(), 'flaps-carte-2026.png');
    const dir = mkdtempSync(join(tmpdir(), 'flaps-passport-dl-'));
    try {
      const path = await download.path();
      const size = statSync(path).size;
      assert.ok(size > 20_000, `PNG trop petit: ${size} octets`);
      const dims = pngSize(readFileSync(path));
      assert.deepEqual(dims, { width: 1176, height: 1320 });
      if (SHOTS_DIR) await download.saveAs(join(SHOTS_DIR, 'passeport-partage.png'));
      console.log(`partage: PNG ${size} octets, ${dims.width}×${dims.height}, ${elapsedMs} ms`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    // ── 12. Fermeture : bouton, focus rendu à la couverture, mémoire effacée ─
    await page.locator('.pp-act--close').click();
    await waitForExpr(page, `getComputedStyle(document.querySelector('.pp-cover')).visibility === 'visible'`);
    assert.equal(await page.locator('.pp-page').isVisible(), false);
    // Strict : le focus est posé dans le même passage que le DOM (effet de mise en page). Dès que la couverture est
    // visible, le focus est donc déjà sur elle, sans image intermédiaire où il serait sur <body>.
    assert.equal(
      await page.evaluate<boolean>(`document.activeElement === document.querySelector('.pp-cover-front')`),
      true,
      'focus rendu à la couverture dès qu’elle réapparaît',
    );
    assert.equal(await page.evaluate<boolean>(`localStorage.getItem('flaps:passport-open') === null`), true);
    await page.waitForTimeout(700);

    // ── 13. Clavier : Entrée ouvre, Espace rouvre après fermeture ───────────
    await page.keyboard.press('Enter');
    await waitForExpr(page, `getComputedStyle(document.querySelector('.pp-cover')).visibility === 'hidden'`);
    await waitForExpr(page, `document.activeElement?.id === 'pp-doc-title'`);
    await page.keyboard.press('Tab'); // tout le contenu du document est atteignable : le premier arrêt est dans la page
    assert.equal(
      await page.evaluate<boolean>(`document.querySelector('.pp-page').contains(document.activeElement)`),
      true,
    );
    await page.locator('.pp-act--close').focus();
    await page.keyboard.press('Enter');
    await waitForExpr(page, `getComputedStyle(document.querySelector('.pp-cover')).visibility === 'visible'`);
    await page.waitForTimeout(700);
    await page.keyboard.press('Space');
    await waitForExpr(page, `getComputedStyle(document.querySelector('.pp-cover')).visibility === 'hidden'`);

    // ── 14. Persistance : l'écran s'ouvre directement après rechargement ───
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('.pp-stats');
    assert.ok(await page.locator('.pp-page').isVisible(), 'ouvert directement');
    assert.equal(await page.locator('.pp-cover-front').isVisible(), false, 'couverture absente');
    await ctx.close();

    // ── 15. prefers-reduced-motion : pas de rotation 3D, simple fondu ──────
    const reduced = await newPage(browser, server, { reducedMotion: 'reduce' });
    await reduced.page.goto(`${server.url}/#/passport`, { waitUntil: 'networkidle' });
    await reduced.page.waitForSelector('.pp-cover-front');
    await reduced.page.locator('.pp-cover-front').click();
    await reduced.page.waitForTimeout(60);
    const rt = await reduced.page.evaluate<string>(`getComputedStyle(document.querySelector('.pp-cover')).transform`);
    assert.equal(rt, 'none', `aucune rotation sous reduced-motion: ${rt}`);
    await waitForExpr(reduced.page, `getComputedStyle(document.querySelector('.pp-cover')).visibility === 'hidden'`);
    assert.ok(await reduced.page.locator('.pp-page').isVisible());
    await reduced.ctx.close();

    // ── 16. Thème clair : le passeport garde sa palette, la carte reste lisible ─
    const light = await newPage(browser, server, {
      theme: 'light',
      init: `localStorage.setItem('flaps:theme','light'); localStorage.setItem('flaps:passport-open','1');`,
    });
    await light.page.goto(`${server.url}/#/passport`, { waitUntil: 'networkidle' });
    await light.page.waitForSelector('.pp-map');
    assert.equal(await light.page.evaluate<string>(`document.documentElement.dataset.theme ?? ''`), 'light');
    const lightColors = await light.page.evaluate<Record<string, string>>(`(() => {
      const c = (sel, prop) => getComputedStyle(document.querySelector(sel))[prop];
      return { ocean: c('.pp-map-ocean', 'fill'), land: c('.pp-map-land', 'fill'), coast: c('.pp-map-land', 'stroke'), arc: c('.pp-arc-stop-a', 'stopColor') };
    })()`);
    assert.equal(lightColors.ocean, colors.ocean);
    assert.equal(lightColors.land, colors.land);
    assert.ok(contrast(lightColors.coast ?? '', lightColors.ocean ?? '') >= 3);
    await shot(light.page, 'passeport-ouvert-clair.png');
    await light.ctx.close();

    // ── 16b. Espagnol : couverture puis document, textes et nom accessible ──
    const es = await newPage(browser, server, { init: `localStorage.setItem('flaps:locale','es');` });
    await es.page.goto(`${server.url}/#/passport`, { waitUntil: 'networkidle' });
    await es.page.waitForSelector('.pp-cover-front');
    assert.equal(await es.page.locator('.pp-cover-title').textContent(), 'PASAPORTE');
    assert.equal(await es.page.locator('.pp-cover-front').getAttribute('aria-label'), 'Abrir el pasaporte de Pilote');
    assert.match((await es.page.locator('.pp-cover-tag').textContent()) ?? '', /CUADERNO DE VUELO/);
    await shot(es.page, 'pasaporte-cerrado-es.png');
    await es.page.locator('.pp-cover-front').click();
    await es.page.waitForSelector('.pp-stats', { state: 'visible' });
    await es.page.waitForTimeout(800);
    await shot(es.page, 'pasaporte-abierto-es.png');
    await es.ctx.close();

    // ── 17. 360 px : pas de débordement, carte lisible ─────────────────────
    const narrow = await newPage(browser, server, {
      width: 360,
      init: `localStorage.setItem('flaps:passport-open','1');`,
    });
    await narrow.page.goto(`${server.url}/#/passport`, { waitUntil: 'networkidle' });
    await narrow.page.waitForSelector('.pp-map');
    assert.equal(
      await narrow.page.evaluate<boolean>(`document.documentElement.scrollWidth > window.innerWidth`),
      false,
      'overflow horizontal à 360 px',
    );
    const narrowMap = await narrow.page.locator('svg.pp-map').boundingBox();
    assert.ok(narrowMap && narrowMap.width >= 290, `carte à 360 px: ${narrowMap?.width}`);
    assert.ok(
      await narrow.page.evaluate<boolean>(
        `(() => { const m = document.querySelector('.pp-mrz'); return [...m.querySelectorAll('span')].every((s) => s.scrollWidth <= m.clientWidth); })()`,
      ),
      'MRZ dans la largeur à 360 px',
    );
    await narrow.ctx.close();

    // ── 18. Échec de génération (toBlob → null) : message clair ────────────
    const err = await newPage(browser, server, {
      reducedMotion: 'reduce',
      init: `HTMLCanvasElement.prototype.toBlob = (cb) => cb(null); localStorage.setItem('flaps:passport-open','1');`,
    });
    await err.page.goto(`${server.url}/#/passport`, { waitUntil: 'networkidle' });
    await err.page.waitForSelector('.pp-stats');
    await err.page.locator('button.pp-act--share').click();
    await err.page.waitForSelector('.notice-error[role="alert"]');
    assert.match((await err.page.locator('.notice-error').textContent()) ?? '', /Impossible de générer l’image/);
    await err.ctx.close();

    // ── 19. Partage annulé (AbortError) : aucune alerte ────────────────────
    const abort = await newPage(browser, server, {
      reducedMotion: 'reduce',
      init: `
        Object.defineProperty(navigator, 'canShare', { value: () => true, configurable: true });
        Object.defineProperty(navigator, 'share', { value: () => Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' })) });
        localStorage.setItem('flaps:passport-open','1');`,
    });
    await abort.page.goto(`${server.url}/#/passport`, { waitUntil: 'networkidle' });
    await abort.page.waitForSelector('.pp-stats');
    await abort.page.locator('button.pp-act--share').click();
    await abort.page.waitForTimeout(800);
    assert.equal(await abort.page.locator('.notice-error').count(), 0, 'AbortError ne doit pas afficher d’erreur');
    await abort.ctx.close();

    // ── 20. Réouverture rapide : l'ancien minuteur n'écourte pas la seconde animation ─
    const quick = await newPage(browser, server);
    await quick.page.goto(`${server.url}/#/passport`, { waitUntil: 'networkidle' });
    await quick.page.waitForSelector('.pp-cover-front');
    // Séquence pilotée dans la page (aucune latence Playwright) : ouvrir à 0 ms, fermer à 200, rouvrir à 250.
    // L'ancien minuteur (700 ms après la 1re ouverture) retirerait `is-opening` à ~700 ms au lieu de ~950 ms.
    const removedAt = await quick.page.evaluate<number>(`new Promise((resolve) => {
      const book = document.querySelector('.pp-book');
      const t0 = performance.now();
      let reopened = false;
      const obs = new MutationObserver(() => {
        if (reopened && !book.classList.contains('is-opening')) { obs.disconnect(); resolve(performance.now() - t0); }
      });
      obs.observe(book, { attributes: true, attributeFilter: ['class'] });
      document.querySelector('.pp-cover-front').click();
      setTimeout(() => document.querySelector('.pp-act--close').click(), 200);
      setTimeout(() => { reopened = true; document.querySelector('.pp-cover-front').click(); }, 250);
    })`);
    assert.ok(
      removedAt >= 900,
      `is-opening retiré trop tôt (${Math.round(removedAt)} ms) : l'ancien minuteur écourte la 2e ouverture`,
    );
    await quick.ctx.close();

    // ── 21. Sans CanvasRenderingContext2D.roundRect (Safari < 16) : le partage fonctionne quand même ─
    const old = await newPage(browser, server, {
      reducedMotion: 'reduce',
      init: `delete CanvasRenderingContext2D.prototype.roundRect; localStorage.setItem('flaps:passport-open','1');`,
    });
    await old.page.goto(`${server.url}/#/passport`, { waitUntil: 'networkidle' });
    await old.page.waitForSelector('.pp-stats');
    assert.equal(await old.page.evaluate<string>(`typeof CanvasRenderingContext2D.prototype.roundRect`), 'undefined');
    const [oldDownload] = await Promise.all([
      old.page.waitForEvent('download', { timeout: 8000 }),
      old.page.locator('button.pp-act--share').click(),
    ]);
    const oldPath = await oldDownload.path();
    assert.deepEqual(pngSize(readFileSync(oldPath)), { width: 1176, height: 1320 });
    assert.ok(statSync(oldPath).size > 20_000, 'PNG non vide sans roundRect');
    assert.equal(await old.page.locator('.notice-error').count(), 0);
    await old.ctx.close();

    // ── 22. Vue Stats en grille bento, records & partage PNG depuis Stats ──
    const bento = await newPage(browser, server, {
      reducedMotion: 'reduce',
      init: `localStorage.setItem('flaps:passport-open','1');`,
    });
    await bento.page.goto(`${server.url}/#/passport`, { waitUntil: 'networkidle' });
    await bento.page.waitForSelector('.pp-stats');
    await bento.page.getByRole('button', { name: 'Stats' }).click();
    await bento.page.waitForSelector('.bento-grid');
    const bentoText = (await bento.page.locator('.bento-view').textContent()) ?? '';
    assert.match(bentoText, /35\s?186\s?km/);
    assert.match(bentoText, /tour de la Terre/);
    assert.match(bentoText, /47 h 08/);
    assert.equal(await bento.page.locator('.bento-record').count(), 4, '4 cartes de records');
    assert.ok(
      bentoText.includes('PER') && bentoText.includes('LHR') && bentoText.includes('QF9'),
      'vol le plus long présent',
    );
    assert.ok(
      bentoText.includes('CDG') && bentoText.includes('LHR') && bentoText.includes('BA303'),
      'vol le plus court présent',
    );
    assert.equal(
      await bento.page.evaluate<boolean>(`document.documentElement.scrollWidth > window.innerWidth`),
      false,
      'aucun débordement horizontal sur Stats',
    );
    const [bentoDownload] = await Promise.all([
      bento.page.waitForEvent('download', { timeout: 8000 }),
      bento.page.locator('.bento-share-btn').click(),
    ]);
    assert.equal(bentoDownload.suggestedFilename(), 'flaps-carte-2026.png');
    const bentoPath = await bentoDownload.path();
    assert.deepEqual(pngSize(readFileSync(bentoPath)), { width: 1176, height: 1320 });
    assert.ok(statSync(bentoPath).size > 20_000, 'PNG non vide depuis la vue Stats');
    await bento.ctx.close();

    console.log('passport e2e OK');
  } finally {
    await browser.close();
    await server.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
