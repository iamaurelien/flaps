import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { startTestServer } from './flights.e2e.ts';

/** Écran Passeport (J7) : compteurs (vols effectués seuls), carte annuelle, export iCal, partage image ≤ 1 s et erreurs de partage. */

async function main(): Promise<void> {
  const browser = await chromium.launch({ headless: true, args: ['--disable-dev-shm-usage', '--disable-gpu'] });
  const server = await startTestServer(true);
  try {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      reducedMotion: 'reduce',
      acceptDownloads: true,
    });
    // partage natif indisponible en headless : on force le repli téléchargement après la génération
    await ctx.addInitScript(`Object.defineProperty(navigator, 'canShare', { value: () => false });`);
    await ctx.addCookies([{ name: server.cookieName, value: server.cookieValue, url: server.url }]);
    const page = await ctx.newPage();

    await page.goto(`${server.url}/#/passport`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.passport-stats');

    // 1. Compteurs exacts du jeu de 12 vols de J2 : seuls les 5 vols effectués comptent (AF1234 actif et AF6204 annulé à part)
    const statValues = await page.locator('.stat-value').allTextContents();
    assert.match(statValues[0] ?? '', /35\s?186\s?km/, `distance: ${statValues[0]}`);
    assert.equal(statValues[1]?.trim(), '47 h 08');
    assert.equal(statValues[2]?.trim(), '6');
    assert.equal(statValues[3]?.trim(), '5');
    const notes = await page.locator('.stack > p.body-muted').allTextContents();
    assert.ok(
      notes.some((n) => /1 vol en cours/.test(n)),
      `note actif: ${notes}`,
    );
    assert.ok(
      notes.some((n) => /1 vol annulé/.test(n)),
      `note annulé: ${notes}`,
    );

    // 2. Carte annuelle 2026 : 5 arcs volés, 8 aéroports, étiquettes visibles
    assert.equal(await page.locator('.passport-map-arc').count(), 5);
    assert.equal(await page.locator('.passport-map-dot').count(), 8);
    assert.equal(await page.locator('.passport-map-label').count(), 8);
    assert.ok((await page.locator('svg[role="img"]').getAttribute('aria-label'))?.includes('2026'));

    // 3. Listes : 6 pays, 5 compagnies (1 vol chacune)
    assert.equal(await page.locator('.chip-list .code-chip').count(), 6);
    const airlines = await page.locator('.chip-airline').allTextContents();
    assert.equal(airlines.length, 5);
    assert.ok(airlines.some((a) => a.includes('QF') && a.includes('Qantas') && a.includes('1 vol')));

    // 4. Une seule année (2026) : navigation année désactivée des deux côtés
    assert.equal(await page.locator('.year-nav-btn:disabled').count(), 2);

    // 5. Pas de défilement horizontal à 390 px
    const { scrollWidth, innerWidth } = await page.evaluate<{ scrollWidth: number; innerWidth: number }>(
      '({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth })',
    );
    assert.ok(scrollWidth <= innerWidth, `horizontal overflow ${scrollWidth} > ${innerWidth}`);

    // 6. Export iCal : lien présent, 200 text/calendar, 12 VEVENT, DTEND du vol actif = arrivée prévue + retard
    const exportHref = await page.locator('a[href="/api/passport.ics"]').getAttribute('href');
    assert.equal(exportHref, '/api/passport.ics');
    const icsRes = await ctx.request.get(`${server.url}/api/passport.ics`);
    assert.equal(icsRes.status(), 200);
    assert.match(icsRes.headers()['content-type'] ?? '', /text\/calendar/);
    const ics = await icsRes.text();
    assert.match(ics, /BEGIN:VCALENDAR\r\n/);
    assert.equal(ics.match(/BEGIN:VEVENT/g)?.length, 12);
    assert.ok(ics.includes('DTSTART:20260615T092500Z')); // AF1234, départ réel 11:25 heure de Paris
    assert.ok(ics.includes('DTEND:20260615T172500Z')); // arrivée prévue 17:00Z + retard 25 min

    // 7. Partage : image PNG générée côté client en ≤ 1 s (repli téléchargement en headless)
    const t0 = Date.now();
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 5000 }),
      page.locator('button.btn--primary', { hasText: 'Partager la carte' }).click(),
    ]);
    const elapsedMs = Date.now() - t0;
    assert.ok(elapsedMs <= 1000, `génération image ${elapsedMs} ms > 1 s`);
    assert.equal(download.suggestedFilename(), 'flaps-carte-2026.png');
    const dir = mkdtempSync(join(tmpdir(), 'flaps-passport-dl-'));
    try {
      const path = await download.path();
      const size = statSync(path).size;
      assert.ok(size > 5000, `PNG trop petit: ${size} octets`);
      console.log(`partage: PNG ${size} octets généré en ${elapsedMs} ms`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    await ctx.close();

    // 8. Échec de génération (toBlob → null) : message d'erreur clair, pas d'UI silencieuse
    const ctxErr = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
    await ctxErr.addInitScript(`
      Object.defineProperty(navigator, 'canShare', { value: () => false });
      HTMLCanvasElement.prototype.toBlob = (cb) => cb(null);
    `);
    await ctxErr.addCookies([{ name: server.cookieName, value: server.cookieValue, url: server.url }]);
    const pageErr = await ctxErr.newPage();
    await pageErr.goto(`${server.url}/#/passport`, { waitUntil: 'networkidle' });
    await pageErr.waitForSelector('.passport-stats');
    await pageErr.locator('button.btn--primary', { hasText: 'Partager la carte' }).click();
    await pageErr.waitForSelector('.notice-error[role="alert"]');
    const errText = await pageErr.locator('.notice-error').textContent();
    assert.match(errText ?? '', /Impossible de générer l’image/, `message d’erreur: ${errText}`);
    await ctxErr.close();

    // 9. Partage annulé par l'utilisateur (AbortError) : aucune alerte d'erreur
    const ctxAbort = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
    await ctxAbort.addInitScript(`
      Object.defineProperty(navigator, 'canShare', { value: () => true });
      Object.defineProperty(navigator, 'share', {
        value: () => Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
      });
    `);
    await ctxAbort.addCookies([{ name: server.cookieName, value: server.cookieValue, url: server.url }]);
    const pageAbort = await ctxAbort.newPage();
    await pageAbort.goto(`${server.url}/#/passport`, { waitUntil: 'networkidle' });
    await pageAbort.waitForSelector('.passport-stats');
    await pageAbort.locator('button.btn--primary', { hasText: 'Partager la carte' }).click();
    await pageAbort.waitForTimeout(500);
    assert.equal(await pageAbort.locator('.notice-error').count(), 0, 'AbortError ne doit pas afficher d’erreur');
    await ctxAbort.close();

    console.log('passport e2e OK');
  } finally {
    await browser.close();
    await server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
