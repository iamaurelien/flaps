import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { startTestServer } from './flights.e2e.ts';

const TILEJSON =
  '{"tilejson":"3.0.0","tiles":["https://tiles.openfreemap.org/planet/20260101/{z}/{x}/{y}.pbf"],"minzoom":0,"maxzoom":14,"attribution":"<a href=\\"https://evil.example\\">X</a>"}';

async function main(): Promise<void> {
  const srv = await startTestServer(true);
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
    // 1. Lazy load, CSP, network allowlist, tile headers, attribution guard
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    });
    await ctx.addCookies([{ name: srv.cookieName, value: srv.cookieValue, url: srv.url }]);
    let tileJsonCount = 0;
    let tileCount = 0;
    const badHeaders: string[] = [];
    await ctx.route('https://tiles.openfreemap.org/**', async (route) => {
      const url = route.request().url();
      const h = await route.request().allHeaders();
      if (h.referer || h.cookie) badHeaders.push(`${url} referer=${h.referer ?? ''} cookie=${h.cookie ?? ''}`);
      if (url === 'https://tiles.openfreemap.org/planet') {
        tileJsonCount += 1;
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'access-control-allow-origin': '*' },
          body: TILEJSON,
        });
      }
      if (url.startsWith('https://tiles.openfreemap.org/planet/') && url.endsWith('.pbf')) {
        tileCount += 1;
        return route.fulfill({
          status: 200,
          contentType: 'application/x-protobuf',
          headers: { 'access-control-allow-origin': '*' },
          body: Buffer.alloc(0),
        });
      }
      return route.abort('blockedbyclient');
    });

    const urls: string[] = [];
    const errors: string[] = [];
    ctx.on('request', (r) => urls.push(r.url()));
    const page = await ctx.newPage();
    await page.addInitScript(
      `window.__csp=[];document.addEventListener('securitypolicyviolation',e=>window.__csp.push(e.effectiveDirective+':'+e.blockedURI));`,
    );
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(e.message));

    await page.goto(`${srv.url}/#/flights`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.flight-list');
    assert.deepEqual(
      urls.filter((u) => /maplibre|\/assets\/map-/i.test(u)),
      [],
      'no MapLibre on #/flights',
    );

    await page.getByRole('link', { name: 'Globe' }).click();
    await page.waitForSelector('[data-globe-status="ready"]', { timeout: 15_000 });
    await page.waitForSelector('canvas.maplibregl-canvas');
    await page.waitForTimeout(400);

    assert.equal(await page.getAttribute('.globe-stage', 'data-webgl'), '1');
    const globeBox = await page.locator('.globe-canvas').boundingBox();
    const canvasBox = await page.locator('canvas.maplibregl-canvas').boundingBox();
    assert.ok(globeBox && globeBox.height >= 400, `globe container collapsed: ${JSON.stringify(globeBox)}`);
    assert.ok(canvasBox && canvasBox.height >= 400, `globe canvas collapsed: ${JSON.stringify(canvasBox)}`);
    assert.ok(
      urls.some((u) => /\/assets\/map-[^/]+\.js$/.test(u)),
      'globe chunk loaded',
    );
    assert.ok(
      urls.some((u) => /\/assets\/maplibre-gl-worker-[^/]+\.js$/.test(u)),
      'worker loaded',
    );
    assert.ok(tileJsonCount >= 1 && tileCount >= 1, 'TileJSON & worker tiles intercepted');
    assert.deepEqual(badHeaders, [], `leaked headers: ${badHeaders.join('; ')}`);
    const credit = await page.locator('.globe-credit').textContent();
    assert.ok(credit?.includes('OpenMapTiles') && credit?.includes('OpenStreetMap'));
    assert.equal(await page.locator('a[href*="evil.example"]').count(), 0);

    const originHost = new URL(srv.url).host;
    for (const u of urls) {
      if (u.startsWith('data:') || u.startsWith('about:')) continue;
      const p = new URL(u);
      assert.ok(p.host === originHost || p.hostname === 'tiles.openfreemap.org', `unexpected host: ${u}`);
      assert.ok(!p.pathname.includes('/fonts/') && !p.pathname.includes('/sprites/'), `forbidden asset: ${u}`);
    }
    assert.deepEqual(await page.evaluate<string[]>('window.__csp'), [], 'zero CSP violations');
    assert.deepEqual(errors, [], `console errors: ${errors.join('; ')}`);
    await ctx.close();
    process.stdout.write('PASS e2e: globe lazy load, CSP, network allowlist & tile headers\n');

    // 2. No-WebGL fallback: chunk not downloaded, fallback visible, warning logged
    const noGlCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    });
    await noGlCtx.addCookies([{ name: srv.cookieName, value: srv.cookieValue, url: srv.url }]);
    const noGlUrls: string[] = [];
    const warns: string[] = [];
    noGlCtx.on('request', (r) => noGlUrls.push(r.url()));
    const noGlPage = await noGlCtx.newPage();
    await noGlPage.addInitScript('HTMLCanvasElement.prototype.getContext = () => null;');
    noGlPage.on('console', (m) => m.type() === 'warning' && warns.push(m.text()));
    await noGlPage.goto(`${srv.url}/#/globe`, { waitUntil: 'networkidle' });
    await noGlPage.waitForSelector('[data-globe-status="no-webgl"]');
    assert.equal(await noGlPage.getAttribute('.globe-stage', 'data-webgl'), '0');
    assert.ok(warns.some((w) => w.includes('WebGL unavailable')));
    assert.deepEqual(
      noGlUrls.filter((u) => /maplibre|\/assets\/map-/i.test(u)),
      [],
    );
    await noGlCtx.close();
    process.stdout.write('PASS e2e: no-WebGL fallback logged without downloading MapLibre chunk\n');
  } finally {
    await browser.close();
    await srv.close();
  }
}

await main();
