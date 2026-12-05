import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { ARC_MIN_POINTS } from '../../src/shared/geodesic.ts';
import { computeOverviewMaxZoom, GLOBE_OVERVIEW_MAX_ZOOM } from '../../src/shared/globeCamera.ts';
import { startTestServer } from './flights.e2e.ts';
import { waitForExpr } from './poll.ts';

const TILEJSON =
  '{"tilejson":"3.0.0","tiles":["https://tiles.openfreemap.org/planet/20260101/{z}/{x}/{y}.pbf"],"minzoom":0,"maxzoom":14,"attribution":"<a href=\\"https://evil.example\\">X</a>"}';

const CHROMIUM_ARGS = [
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist',
  '--disable-dev-shm-usage',
];

interface SphereProbe {
  dark: string[];
  light: string[];
  arcCount: number;
  omt: boolean;
  layers: string[];
}

const SPHERE_PROBE = `(async () => {
  const h = document.querySelector('.globe-canvas').__flapsGlobe;
  const map = h.map;
  const read = () => [
    map.getPaintProperty('land-bg', 'background-color'),
    getComputedStyle(document.documentElement).getPropertyValue('--globe-ocean').trim(),
  ];
  const root = document.documentElement;
  const original = root.dataset.theme;
  const settle = () => new Promise((r) => { setTimeout(r, 1000); requestAnimationFrame(() => requestAnimationFrame(r)); });
  root.dataset.theme = 'dark';
  await settle();
  const dark = read();
  root.dataset.theme = 'light';
  await settle();
  const light = read();
  if (original === undefined) delete root.dataset.theme; else root.dataset.theme = original;
  await settle();
  return {
    dark, light,
    arcCount: h.getArcsData().features.length,
    omt: Boolean(map.getSource('omt')),
    layers: map.getStyle().layers.map((l) => l.id).filter((id) => id.startsWith('arcs-')),
  };
})()`;

function assertSphere(p: SphereProbe): void {
  assert.deepEqual(p.dark, [p.dark[1], p.dark[1]], `dark sphere = ocean token: ${p.dark}`);
  assert.deepEqual(p.light, [p.light[1], p.light[1]], `light sphere = ocean token: ${p.light}`);
  assert.notEqual(p.dark[0], p.light[0], 'sphere colour follows the theme');
}

/** Rejects after `ms` instead of hanging forever (CI kills the whole job after 20 minutes otherwise). */
async function bounded<T>(label: string, ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${ms}ms: ${label}`)), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Arcs are applied in time slices after `ready`: wait for the status, the DOM count and the full feature set. */
async function waitForArcs(page: import('playwright').Page, count: number): Promise<void> {
  await page.waitForSelector(`[data-globe-status="ready"][data-globe-arcs="${count}"]`, { timeout: 15_000 });
  await waitForExpr(
    page,
    `document.querySelector('.globe-canvas')?.__flapsGlobe?.getArcsData().features.length === ${count}`,
  );
  await page.waitForTimeout(300);
}

async function mockOpenFreeMap(
  ctx: import('playwright').BrowserContext,
  stats?: { tileJson: number; tiles: number; badHeaders: string[] },
): Promise<void> {
  await ctx.route('https://tiles.openfreemap.org/**', async (route) => {
    const url = route.request().url();
    if (stats) {
      const h = await route.request().allHeaders();
      if (h.referer || h.cookie) stats.badHeaders.push(`${url} referer=${h.referer ?? ''} cookie=${h.cookie ?? ''}`);
    }
    if (url === 'https://tiles.openfreemap.org/planet') {
      if (stats) stats.tileJson += 1;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: TILEJSON,
      });
    }
    if (url.startsWith('https://tiles.openfreemap.org/planet/') && url.endsWith('.pbf')) {
      if (stats) stats.tiles += 1;
      return route.fulfill({
        status: 200,
        contentType: 'application/x-protobuf',
        headers: { 'access-control-allow-origin': '*' },
        body: Buffer.alloc(0),
      });
    }
    return route.abort('blockedbyclient');
  });
}

async function runChromiumSuite(srv: Awaited<ReturnType<typeof startTestServer>>): Promise<void> {
  const browser = await chromium.launch({ headless: true, args: CHROMIUM_ARGS });
  try {
    // 1. Lazy load, CSP, network allowlist, tile headers, arcs, camera, selection, 5 round-trips
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    });
    await ctx.addCookies([{ name: srv.cookieName, value: srv.cookieValue, url: srv.url }]);
    const stats = { tileJson: 0, tiles: 0, badHeaders: [] as string[] };
    await mockOpenFreeMap(ctx, stats);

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
    await waitForArcs(page, 11);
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
    assert.ok(stats.tileJson >= 1 && stats.tiles >= 1, 'TileJSON & worker tiles intercepted');
    assert.deepEqual(stats.badHeaders, [], `leaked headers: ${stats.badHeaders.join('; ')}`);
    const credit = await page.locator('.globe-credit').textContent();
    assert.ok(credit?.includes('OpenMapTiles') && credit?.includes('OpenStreetMap'));
    assert.equal(await page.locator('a[href*="evil.example"]').count(), 0);

    // Inspect MapLibre layers, 11 arcs, elevated 3D layer, camera bounds, overview zoom cap, arc curvature, selection, and theme repaint
    const mapCheck = await page.evaluate<{
      arcLayers: string[];
      hasElevatedLayer: boolean;
      elevatedVertices: number;
      arcCount: number;
      hasCancelled: boolean;
      divertedDest: string | null;
      outsideCount: number;
      zoom: number;
      centerLat: number;
      haloOpacity: number;
      shadingOpacity: number;
      haloPointerEvents: string;
      shadingPointerEvents: string;
      longArcPoints: number;
      longArcMidDeviationPx: number;
      selectedState: boolean;
      labelCountAfterSelect: number;
      labelCountAfterClear: number;
      lightColor: string;
    }>(`(() => {
      const h = document.querySelector('.globe-canvas').__flapsGlobe;
      const map = h.map;
      const layers = map.getStyle().layers.map(l => l.id);
      const arcLayers = layers.filter(id => id.startsWith('arcs-'));
      const hasElevatedLayer = Boolean(map.getLayer('flight-arcs-3d'));
      const elevatedVertices = h.getElevatedVertexCount();
      const data = h.getArcsData();
      const features = data.features || [];
      const pad = { top: 80, right: 24, bottom: 96, left: 24 };
      const w = map.getContainer().clientWidth;
      const ht = map.getContainer().clientHeight;
      let outsideCount = 0;
      for (const f of features) {
        const coords = f.geometry.type === 'LineString'
          ? [f.geometry.coordinates[0], f.geometry.coordinates[f.geometry.coordinates.length - 1]]
          : [f.geometry.coordinates[0][0], f.geometry.coordinates[f.geometry.coordinates.length - 1].slice(-1)[0]];
        for (const pt of coords) {
          const p = map.project(pt);
          if (p.x < pad.left - 1 || p.x > w - pad.right + 1 || p.y < pad.top - 1 || p.y > ht - pad.bottom + 1) {
            outsideCount += 1;
          }
        }
      }
      const longArc = features.find(f => f.properties.flightNumber === 'AF1234' && f.geometry.type === 'LineString');
      const longCoords = longArc ? longArc.geometry.coordinates : [];
      let longArcMidDeviationPx = 0;
      if (longCoords.length >= 3) {
        const p0 = map.project(longCoords[0]);
        const p1 = map.project(longCoords[longCoords.length - 1]);
        const pm = map.project(longCoords[Math.floor(longCoords.length / 2)]);
        const chord = Math.hypot(p1.x - p0.x, p1.y - p0.y);
        if (chord > 0) {
          longArcMidDeviationPx =
            Math.abs((p1.y - p0.y) * pm.x - (p1.x - p0.x) * pm.y + p1.x * p0.y - p1.y * p0.x) / chord;
        }
      }
      const haloEl = document.querySelector('.globe-halo');
      const shadingEl = document.querySelector('.globe-shading');
      const haloStyle = haloEl ? getComputedStyle(haloEl) : null;
      const shadingStyle = shadingEl ? getComputedStyle(shadingEl) : null;
      const firstId = features[0].id;
      h.selectFlight(firstId);
      const selectedState = Boolean(map.getFeatureState({ source: 'arcs', id: firstId })?.selected);
      const labelCountAfterSelect = document.querySelectorAll('.globe-iata-label').length;
      h.selectFlight(null);
      const labelCountAfterClear = document.querySelectorAll('.globe-iata-label').length;
      document.documentElement.dataset.theme = 'light';
      return new Promise((resolve) => requestAnimationFrame(() => {
        const expr = map.getPaintProperty('arcs-upcoming', 'line-color');
        document.documentElement.dataset.theme = 'dark';
        resolve({
          arcLayers,
          hasElevatedLayer,
          elevatedVertices,
          arcCount: features.length,
          hasCancelled: features.some(f => f.properties.flightNumber === 'AF6204'),
          divertedDest: features.find(f => f.properties.flightNumber === 'IB6251')?.properties.destination ?? null,
          outsideCount,
          zoom: map.getZoom(),
          centerLat: map.getCenter().lat,
          haloOpacity: Number(haloStyle?.opacity ?? 0),
          shadingOpacity: Number(shadingStyle?.opacity ?? 0),
          haloPointerEvents: haloStyle?.pointerEvents ?? '',
          shadingPointerEvents: shadingStyle?.pointerEvents ?? '',
          longArcPoints: longCoords.length,
          longArcMidDeviationPx,
          selectedState,
          labelCountAfterSelect,
          labelCountAfterClear,
          lightColor: JSON.stringify(expr),
        });
      }));
    })()`);

    assert.deepEqual(mapCheck.arcLayers.sort(), ['arcs-hit', 'arcs-past', 'arcs-upcoming'], 'exact 3 arc layers');
    assert.equal(mapCheck.hasElevatedLayer, true, 'custom 3D layer flight-arcs-3d mounted');
    assert.ok(mapCheck.elevatedVertices > 0, `flight-arcs-3d populated (${mapCheck.elevatedVertices} vertices)`);
    assert.equal(mapCheck.arcCount, 11, '12 fake flights -> 11 arcs (cancelled excluded)');
    assert.equal(mapCheck.hasCancelled, false, 'cancelled AF6204 excluded');
    assert.equal(mapCheck.divertedDest, 'BOS', 'diverted IB6251 ends at BOS');
    assert.equal(mapCheck.outsideCount, 0, 'all projected endpoints fall inside padded frame');
    const overviewCap = computeOverviewMaxZoom({ width: 390, height: 844 }, mapCheck.centerLat);
    assert.ok(
      mapCheck.zoom <= overviewCap + 1e-4 && mapCheck.zoom <= GLOBE_OVERVIEW_MAX_ZOOM,
      `overview zoom ${mapCheck.zoom} must stay <= cap ${overviewCap}`,
    );
    assert.ok(mapCheck.haloOpacity > 0.5 && mapCheck.shadingOpacity > 0.5, 'atmosphere & sphere shading visible');
    assert.equal(mapCheck.haloPointerEvents, 'none', 'halo does not steal pointer events');
    assert.equal(mapCheck.shadingPointerEvents, 'none', 'shading does not steal pointer events');
    assert.ok(
      mapCheck.longArcPoints >= ARC_MIN_POINTS,
      `AF1234 arc points ${mapCheck.longArcPoints} >= ${ARC_MIN_POINTS}`,
    );
    assert.ok(
      mapCheck.longArcMidDeviationPx >= 3,
      `AF1234 projected midpoint bends ${mapCheck.longArcMidDeviationPx.toFixed(2)}px off straight chord (>= 3px)`,
    );
    assert.equal(mapCheck.selectedState, true, 'selection uses feature-state');
    assert.equal(mapCheck.labelCountAfterSelect, 2, '2 DOM IATA labels for selected flight');
    assert.equal(mapCheck.labelCountAfterClear, 0, '0 DOM IATA labels when deselected');
    assert.ok(
      mapCheck.lightColor.includes('#0b6b79'),
      `theme updated arc paint via setPaintProperty: ${mapCheck.lightColor}`,
    );

    // Click on the visible elevated 3D ribbon (LX38 ZRH->SFO over Greenland) selects LX38 rather than deselecting.
    const lxProbe = await page.evaluate<{
      id: string;
      ribbonPt: { x: number; y: number } | null;
      groundPt: { x: number; y: number } | null;
    }>(`(() => {
      const h = document.querySelector('.globe-canvas').__flapsGlobe;
      const f = h.getArcsData().features.find(x => x.properties.flightNumber === 'LX38');
      if (!f) return { id: '', ribbonPt: null, groundPt: null };
      const coords = f.geometry.coordinates;
      const mid = coords[Math.floor(coords.length / 2)];
      const gp = h.map.project(mid);
      return { id: f.id, ribbonPt: h.projectElevatedArcPoint(f.id, 0.5), groundPt: { x: gp.x, y: gp.y } };
    })()`);
    assert.ok(lxProbe.id && lxProbe.ribbonPt && lxProbe.groundPt, 'LX38 elevated midpoint projected');
    const ribbonLiftPx = Math.hypot(lxProbe.ribbonPt.x - lxProbe.groundPt.x, lxProbe.ribbonPt.y - lxProbe.groundPt.y);
    assert.ok(ribbonLiftPx >= 4, `LX38 ribbon visibly elevated above ground track (${ribbonLiftPx.toFixed(1)}px)`);
    await page.mouse.click(canvasBox.x + lxProbe.ribbonPt.x, canvasBox.y + lxProbe.ribbonPt.y);
    await page.waitForSelector('#flight-sheet-title', { timeout: 5_000 });
    assert.ok(
      (await page.locator('#flight-sheet-title').textContent())?.includes('LX38'),
      'clicking elevated 3D ribbon selects LX38',
    );
    await page.getByRole('button', { name: 'Fermer' }).click();
    await page.waitForSelector('#flight-sheet-title', { state: 'detached' });

    // Regression: WebGL context loss + restore (300 ms) must restore custom layer `flight-arcs-3d` with its mesh.
    const lost = await page.evaluate<boolean>(`(() => {
      const canvas = document.querySelector('canvas.maplibregl-canvas');
      const gl = canvas?.getContext('webgl2') || canvas?.getContext('webgl');
      const ext = gl?.getExtension('WEBGL_lose_context');
      if (!ext) return false;
      ext.loseContext();
      setTimeout(() => ext.restoreContext(), 300);
      return true;
    })()`);
    assert.equal(lost, true, 'WEBGL_lose_context extension available for context-loss regression');
    await page.waitForTimeout(500);
    await waitForExpr(
      page,
      `(() => { const h = document.querySelector('.globe-canvas')?.__flapsGlobe; return Boolean(h && h.map.isStyleLoaded() && h.map.getLayer('flight-arcs-3d') && h.getElevatedVertexCount() > 0); })()`,
      10_000,
    );
    const afterRestore = await page.evaluate<{ hasLayer: boolean; vertices: number }>(`(() => {
      const h = document.querySelector('.globe-canvas').__flapsGlobe;
      return { hasLayer: Boolean(h.map.getLayer('flight-arcs-3d')), vertices: h.getElevatedVertexCount() };
    })()`);
    assert.equal(afterRestore.hasLayer, true, 'flight-arcs-3d restored after WebGL context loss');
    assert.ok(afterRestore.vertices > 0, `flight-arcs-3d mesh re-uploaded (${afterRestore.vertices} vertices)`);

    const originHost = new URL(srv.url).host;
    for (const u of urls) {
      if (u.startsWith('data:') || u.startsWith('about:')) continue;
      const p = new URL(u);
      assert.ok(p.host === originHost || p.hostname === 'tiles.openfreemap.org', `unexpected host: ${u}`);
      assert.ok(!p.pathname.includes('/fonts/') && !p.pathname.includes('/sprites/'), `forbidden asset: ${u}`);
    }

    // 5 round-trips #/globe <-> #/flights: single canvas, zero console errors
    for (let i = 0; i < 5; i++) {
      await page.getByRole('link', { name: 'Vols' }).click();
      await page.waitForSelector('.board-strip');
      await page.waitForSelector('.flight-list');
      assert.equal(await page.locator('canvas.maplibregl-canvas').count(), 0);
      await page.getByRole('link', { name: 'Globe' }).click();
      await page.waitForSelector('[data-globe-status="ready"]', { timeout: 15_000 });
      assert.equal(await page.locator('canvas.maplibregl-canvas').count(), 1);
    }

    // Europe-only flights still cap initial overview zoom under computeOverviewMaxZoom (limb stays visible)
    await page.route('**/api/flights', async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as {
        upcoming: Array<{ flightNumber: string }>;
        past: Array<{ flightNumber: string }>;
      };
      const europe = {
        upcoming: body.upcoming.filter((f) => f.flightNumber === 'AF1680'),
        past: body.past.filter((f) => f.flightNumber === 'BA303'),
      };
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(europe) });
    });
    await page.getByRole('link', { name: 'Vols' }).click();
    await page.waitForSelector('.board-strip');
    await page.waitForSelector('.flight-list');
    await page.getByRole('link', { name: 'Globe' }).click();
    await waitForArcs(page, 2);
    const eurCam = await page.evaluate<{ zoom: number; lat: number }>(`(() => {
      const m = document.querySelector('.globe-canvas').__flapsGlobe.map;
      return { zoom: m.getZoom(), lat: m.getCenter().lat };
    })()`);
    const eurCap = computeOverviewMaxZoom({ width: 390, height: 844 }, eurCam.lat);
    assert.ok(
      eurCam.zoom <= eurCap + 1e-4 && eurCam.zoom <= 2.2,
      `Europe-only overview zoom ${eurCam.zoom} must stay <= cap ${eurCap}`,
    );

    assert.deepEqual(await page.evaluate<string[]>('window.__csp'), [], 'zero CSP violations');
    assert.deepEqual(errors, [], `console errors: ${errors.join('; ')}`);
    await ctx.close();
    process.stdout.write(
      'PASS e2e: globe lazy load, arcs, camera, curvature, overview cap, selection, CSP & 5 round-trips\n',
    );

    // 2. Offline Service Worker test: banner visible, globe + arcs rendered on solid sphere, zero tiles cached
    const offCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      reducedMotion: 'reduce',
      serviceWorkers: 'allow',
    });
    await offCtx.addCookies([{ name: srv.cookieName, value: srv.cookieValue, url: srv.url }]);
    await mockOpenFreeMap(offCtx);
    const offPage = await offCtx.newPage();
    offPage.setDefaultTimeout(15_000);
    offPage.setDefaultNavigationTimeout(20_000);
    const offPageErrors: string[] = [];
    const offLog: string[] = [];
    offPage.on('pageerror', (e) => offPageErrors.push(e.message));
    offPage.on('console', (m) => offLog.push(`console.${m.type()}: ${m.text()}`));
    const swResponses: string[] = [];
    offPage.on('response', (r) => {
      if (new URL(r.url()).pathname === '/sw.js')
        swResponses.push(`${r.status()} ${r.headers()['content-type'] ?? ''}`);
    });
    offPage.on('requestfailed', (r) => offLog.push(`requestfailed: ${r.url()} ${r.failure()?.errorText ?? ''}`));

    // Whole scenario is bounded; on failure the page/SW state is printed and the context is always closed.
    const offlineScenario = async (): Promise<void> => {
      await offPage.goto(`${srv.url}/#/flights`, { waitUntil: 'networkidle' });
      await offPage.waitForSelector('.flight-list');
      await waitForExpr(offPage, "document.readyState === 'complete'", 10_000);
      // The app registers on `load` (or at once if `load` already fired); poll it (a bare `serviceWorker.ready` never settles if it fails).
      await waitForExpr(
        offPage,
        'navigator.serviceWorker.getRegistration().then((r) => Boolean(r && r.active))',
        30_000,
      );
      // First install: clients.claim() fires `controllerchange`, and the app reloads itself once.
      await waitForExpr(offPage, 'navigator.serviceWorker.controller !== null', 30_000);
      await offPage.waitForLoadState('networkidle');
      await offPage.waitForTimeout(500);
      await offPage.waitForSelector('.flight-list');

      // Navigate to Globe while offline: SW precache serves globe chunk + worker; banner visible on solid sphere
      await offCtx.setOffline(true);
      await offPage.getByRole('link', { name: 'Globe' }).click();
      await offPage.waitForSelector('[data-globe-status="ready"]', { timeout: 45_000 });
      await offPage.waitForSelector('.globe-banner', { timeout: 5_000 });
      const bannerText = await offPage.locator('.globe-banner').textContent();
      assert.ok(bannerText?.includes('Fond de carte indisponible hors ligne'), `banner text: ${bannerText}`);
      assert.equal(await offPage.locator('canvas.maplibregl-canvas').count(), 1);

      // Offline from a cold navigation: no flights (the API is never cached) and no tile source.
      // The solid sphere is painted with the ocean token in both themes so it stays readable.
      const sphere = await offPage.evaluate<SphereProbe>(SPHERE_PROBE);
      assert.equal(sphere.omt, false, 'offline: no tile source');
      assertSphere(sphere);

      // Go back online to load flights, then offline again: globe keeps 11 arcs rendered with offline banner
      await offCtx.setOffline(false);
      await offPage.getByRole('link', { name: 'Vols' }).click();
      await offPage.waitForSelector('.board-strip');
      await offPage.waitForSelector('.flight-list');
      await offPage.getByRole('link', { name: 'Globe' }).click();
      await waitForArcs(offPage, 11);
      await offCtx.setOffline(true);
      await offPage.waitForSelector('.globe-banner', { timeout: 5_000 });
      assert.equal(await offPage.getAttribute('.globe-stage', 'data-globe-arcs'), '11');
      // Arcs stay rendered on the sphere once the basemap is gone (both themes).
      const sphereWithArcs = await offPage.evaluate<SphereProbe>(SPHERE_PROBE);
      assert.equal(sphereWithArcs.arcCount, 11, 'offline: 11 arcs still rendered on the solid sphere');
      assert.deepEqual(
        sphereWithArcs.layers.sort(),
        ['arcs-hit', 'arcs-past', 'arcs-upcoming'],
        'arc layers kept offline',
      );
      assertSphere(sphereWithArcs);

      const cacheInfo = await offPage.evaluate<{ keys: string[]; urls: string[] }>(`(async () => {
        const keys = await caches.keys();
        const urls = [];
        for (const k of keys) {
          const c = await caches.open(k);
          for (const r of await c.keys()) urls.push(r.url);
        }
        return { keys, urls };
      })()`);
      assert.ok(
        cacheInfo.keys.length === 1 && cacheInfo.keys[0]?.startsWith('flaps-shell-'),
        `caches: ${cacheInfo.keys}`,
      );
      assert.equal(
        cacheInfo.urls.filter((u) => new URL(u).host !== originHost || u.includes('/planet') || u.includes('/api/'))
          .length,
        0,
        'no cross-origin, tile, or /api URLs cached',
      );
      assert.deepEqual(offPageErrors, [], `offline pageerrors: ${offPageErrors.join('; ')}`);
    };
    try {
      await bounded('offline SW scenario', 150_000, offlineScenario());
    } catch (err) {
      const state = await bounded(
        'SW diagnostics',
        5_000,
        offPage.evaluate<string>(
          `(async () => { const r = await navigator.serviceWorker.getRegistration(); return JSON.stringify({ url: location.href, online: navigator.onLine, controller: Boolean(navigator.serviceWorker.controller), active: r?.active?.state ?? null, waiting: r?.waiting?.state ?? null, installing: r?.installing?.state ?? null }); })()`,
        ),
      ).catch((e: unknown) => `unavailable (${String(e)})`);
      const regs = await bounded(
        'SW registrations',
        5_000,
        offPage.evaluate<string>('navigator.serviceWorker.getRegistrations().then((r) => String(r.length))'),
      ).catch((e: unknown) => `unavailable (${String(e)})`);
      process.stderr.write(
        `offline scenario failed. sw.js responses: [${swResponses.join(', ')}]; getRegistrations().length: ${regs}\n`,
      );
      process.stderr.write(`offline scenario failed. SW state: ${state}\n${offLog.slice(-30).join('\n')}\n`);
      throw err;
    } finally {
      await bounded('close offline context', 10_000, offCtx.close()).catch(() => undefined);
    }
    process.stdout.write('PASS e2e: offline SW banner, solid sphere with arcs & clean cache\n');

    // 3. No-WebGL fallback: chunk not downloaded, fallback visible, warning logged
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
  }
}

async function runWebKitSuite(srv: Awaited<ReturnType<typeof startTestServer>>): Promise<void> {
  const browser = await webkit.launch({ headless: true });
  try {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    });
    await ctx.addCookies([{ name: srv.cookieName, value: srv.cookieValue, url: srv.url }]);
    await mockOpenFreeMap(ctx);
    const page = await ctx.newPage();
    await page.addInitScript(
      `window.__csp=[];document.addEventListener('securitypolicyviolation',e=>window.__csp.push(e.effectiveDirective+':'+e.blockedURI));`,
    );
    await page.goto(`${srv.url}/#/flights`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.flight-list');
    // Keyboard navigation to Globe link
    await page.getByRole('link', { name: 'Globe' }).focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector('.globe-stage');
    const webgl = await page.getAttribute('.globe-stage', 'data-webgl');
    if (webgl === '1') {
      await waitForArcs(page, 11);
      assert.equal(await page.locator('canvas.maplibregl-canvas').count(), 1);
      process.stdout.write('PASS e2e (WebKit): WebGL=1, keyboard nav, 11 arcs & 0 CSP violations\n');
    } else {
      await page.waitForSelector('[data-globe-status="no-webgl"]');
      assert.ok((await page.locator('.globe-card').textContent())?.includes('WebGL indisponible'));
      process.stdout.write('PASS e2e (WebKit): WebGL=0 fallback verified, keyboard nav & 0 CSP violations\n');
    }
    assert.deepEqual(await page.evaluate<string[]>('window.__csp'), [], 'WebKit zero CSP violations');
    await ctx.close();
  } finally {
    await browser.close();
  }
}

const WATCHDOG_MS = 8 * 60_000;

async function main(): Promise<void> {
  // Last resort: a stuck browser or server handle must fail the run, never hang it until the CI job timeout.
  const watchdog = setTimeout(() => {
    process.stderr.write(`globe e2e watchdog: no completion after ${WATCHDOG_MS / 1000}s, aborting\n`);
    process.exit(1);
  }, WATCHDOG_MS);
  const srv = await startTestServer(true);
  try {
    await runChromiumSuite(srv);
    if (process.env.FLAPS_E2E_SKIP_WEBKIT === '1') {
      // Explicit, logged opt-out for hosts without WebKit system libraries. CI never sets it.
      process.stdout.write('SKIP e2e (WebKit): FLAPS_E2E_SKIP_WEBKIT=1\n');
    } else {
      await runWebKitSuite(srv);
    }
  } finally {
    clearTimeout(watchdog);
    await srv.close();
  }
}

await main();
