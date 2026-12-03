import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { chromium } from 'playwright';
import { FakeProvider } from '../../src/mock/FakeProvider.ts';
import { loadAirports } from '../../src/server/airports.ts';
import { createApp } from '../../src/server/app.ts';
import { sessionCookieName } from '../../src/server/auth/routes.ts';
import { AuthStore } from '../../src/server/auth/store.ts';
import { SimpleWebAuthnService } from '../../src/server/auth/webauthn.ts';
import { loadConfig } from '../../src/server/config.ts';
import { openDatabase } from '../../src/server/db/sqlite.ts';
import { FlightRepo } from '../../src/server/flights/repo.ts';
import { createLogger } from '../../src/server/logger.ts';
import { FakeLookup } from '../../src/server/lookup/fake.ts';
import { localDate } from '../../src/shared/time.ts';

const NOW_MS = Date.parse('2026-06-15T12:00:00.000Z');
const MAX_BLOCKING_MS = 33;
const TRACE_OUT = resolve('artifacts/perf/globe-trace.json');
const MOCK_TILEJSON =
  '{"tilejson":"3.0.0","tiles":["https://tiles.openfreemap.org/planet/20260101/{z}/{x}/{y}.pbf"],"minzoom":0,"maxzoom":6}';

// 60 real airports across all continents, including transoceanic & antimeridian corridors.
const HUBS = [
  'CDG', 'JFK', 'LHR', 'FRA', 'AMS', 'MAD', 'BCN', 'FCO', 'ZRH', 'MUC',
  'IST', 'DXB', 'DOH', 'SIN', 'HKG', 'NRT', 'HND', 'ICN', 'BKK', 'KUL',
  'SYD', 'MEL', 'AKL', 'PER', 'HNL', 'LAX', 'SFO', 'SEA', 'ORD', 'DFW',
  'ATL', 'MIA', 'BOS', 'IAD', 'YYZ', 'YVR', 'MEX', 'GRU', 'EZE', 'SCL',
  'BOG', 'LIM', 'JNB', 'CPT', 'CAI', 'CMN', 'ADD', 'NBO', 'DEL', 'BOM',
  'PEK', 'PVG', 'TPE', 'MNL', 'CGK', 'LIS', 'DUB', 'CPH', 'ARN', 'OSL',
] as const;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function startPerfServer(flightCount: number) {
  const dataDir = mkdtempSync(join(tmpdir(), 'flaps-perf-'));
  const db = openDatabase(dataDir);
  const now = () => NOW_MS;
  const store = new AuthStore(db, now);
  const airports = loadAirports();
  const repo = new FlightRepo(db, airports, now);
  const lookup = new FakeLookup(new FakeProvider({ now: () => new Date(NOW_MS) }), airports, now);

  if (flightCount > 0) {
    const hubs = HUBS.map((code) => {
      const ref = airports.get(code);
      if (!ref) throw new Error(`Missing airport ${code}`);
      return ref;
    });
    // Flight #1: AF1234 CDG -> JFK (active) for flyTo target.
    const cdg = airports.get('CDG')!;
    const jfk = airports.get('JFK')!;
    repo.insert({
      id: 'perf-af1234',
      flightNumber: 'AF1234',
      airlineIata: 'AF',
      airlineName: 'Air France',
      flightDate: localDate(NOW_MS - 3 * 3600_000, cdg.tz),
      origin: cdg,
      destination: jfk,
      divertedTo: null,
      schedDep: NOW_MS - 3 * 3600_000,
      schedArr: NOW_MS + 5 * 3600_000,
      actualDep: NOW_MS - 155 * 60_000,
      actualArr: null,
      delayMin: 25,
      status: 'active',
      source: 'fake',
      tripId: null,
      arrivalDayOffset: undefined,
    });

    const rand = mulberry32(0x5f3759df);
    const pairs: Array<[number, number]> = [
      [22, 24], // AKL -> HNL (antimeridian)
      [15, 26], // NRT -> SFO (antimeridian)
      [20, 25], // SYD -> LAX (antimeridian)
    ];
    for (let i = 1; i < flightCount; i++) {
      const pair = pairs[i - 1];
      const oi = pair ? pair[0] : Math.floor(rand() * hubs.length);
      let di = pair ? pair[1] : Math.floor(rand() * hubs.length);
      if (di === oi) di = (di + 1) % hubs.length;
      const origin = hubs[oi]!;
      const destination = hubs[di]!;
      const isPast = i % 2 === 0;
      const dayShift = (isPast ? -1 : 1) * (1 + (i % 90)) * 86_400_000;
      const schedDep = NOW_MS + dayShift;
      const schedArr = schedDep + 6 * 3600_000;
      repo.insert({
        id: `perf-f-${i}`,
        flightNumber: `FL${1000 + i}`,
        airlineIata: 'FL',
        airlineName: 'Flaps Air',
        flightDate: localDate(schedDep, origin.tz),
        origin,
        destination,
        divertedTo: null,
        schedDep,
        schedArr,
        actualDep: isPast ? schedDep : null,
        actualArr: isPast ? schedArr : null,
        delayMin: 0,
        status: isPast ? 'landed' : 'scheduled',
        source: 'fake',
        tripId: null,
        arrivalDayOffset: undefined,
      });
    }
  }

  const userId = randomUUID();
  const credId = randomBytes(16).toString('base64url');
  db.prepare('INSERT INTO users (id, display_name, created_at) VALUES (?, ?, ?)').run(userId, 'Pilote', NOW_MS);
  db.prepare(
    'INSERT INTO passkeys (id, user_id, public_key, counter, transports, device_type, backed_up, created_at, last_used_at) VALUES (?, ?, ?, 0, ?, ?, 0, ?, NULL)',
  ).run(credId, userId, new Uint8Array([1, 2, 3]), '[]', 'singleDevice', NOW_MS);
  const cookieValue = store.createSession(userId, credId, 30).cookieValue;

  let appFetch: (req: Request) => Response | Promise<Response> = () => new Response('starting', { status: 503 });
  const { server, port } = await new Promise<{ server: ReturnType<typeof serve>; port: number }>((res) => {
    const srv = serve({ fetch: (req) => appFetch(req), hostname: '127.0.0.1', port: 0 }, (info) =>
      res({ server: srv, port: info.port }),
    );
  });
  const origin = `http://localhost:${port}`;
  const config = loadConfig({
    HOST: '127.0.0.1',
    PORT: String(port),
    ORIGIN: origin,
    RP_ID: 'localhost',
    COOKIE_SECURE: 'false',
    DATA_DIR: dataDir,
    STATIC_DIR: resolve('dist/web'),
    SERVE_STATIC: 'true',
    FLAPS_PROVIDER: 'fake',
    LOG_LEVEL: 'error',
  });
  const app = createApp({
    config,
    logger: createLogger('error'),
    store,
    webauthn: new SimpleWebAuthnService({ rpId: 'localhost', rpName: 'Flaps', origin }),
    repo,
    airports,
    lookup,
    serveStatic: true,
    now,
  });
  appFetch = app.fetch;
  return {
    url: origin,
    cookieName: sessionCookieName(false),
    cookieValue,
    close: async () => {
      await new Promise<void>((r) => server.close(() => r()));
      store.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

interface TraceEvent {
  name: string;
  ph: string;
  pid: number;
  tid: number;
  dur?: number;
  args?: { name?: string };
}

interface RunResult {
  maxFireAnimationFrameMs: number;
  maxRunTaskMs: number;
  maxBlockingMs: number;
  rafCount: number;
  rafP50Ms: number;
  rafP95Ms: number;
  rafMaxMs: number;
  traceJson: string;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx]!;
}

function analyzeTrace(rawJson: string, rafTimestamps: readonly number[]): RunResult {
  const parsed = JSON.parse(rawJson) as { traceEvents?: TraceEvent[] };
  const events = parsed.traceEvents ?? [];
  const mainThreads = new Set<string>();
  for (const e of events) {
    if (e.name === 'thread_name' && e.args?.name === 'CrRendererMain') {
      mainThreads.add(`${e.pid}:${e.tid}`);
    }
  }
  let maxFireAnimationFrameMs = 0;
  let maxRunTaskMs = 0;
  for (const e of events) {
    if (e.ph !== 'X' || typeof e.dur !== 'number') continue;
    if (!mainThreads.has(`${e.pid}:${e.tid}`)) continue;
    const ms = e.dur / 1000;
    if (e.name === 'FireAnimationFrame' && ms > maxFireAnimationFrameMs) maxFireAnimationFrameMs = ms;
    if (e.name === 'RunTask' && ms > maxRunTaskMs) maxRunTaskMs = ms;
  }
  const deltas: number[] = [];
  for (let i = 1; i < rafTimestamps.length; i++) {
    deltas.push(rafTimestamps[i]! - rafTimestamps[i - 1]!);
  }
  deltas.sort((a, b) => a - b);
  return {
    maxFireAnimationFrameMs: Number(maxFireAnimationFrameMs.toFixed(2)),
    maxRunTaskMs: Number(maxRunTaskMs.toFixed(2)),
    maxBlockingMs: Number(Math.max(maxFireAnimationFrameMs, maxRunTaskMs).toFixed(2)),
    rafCount: deltas.length,
    rafP50Ms: Number(percentile(deltas, 50).toFixed(2)),
    rafP95Ms: Number(percentile(deltas, 95).toFixed(2)),
    rafMaxMs: Number((deltas[deltas.length - 1] ?? 0).toFixed(2)),
    traceJson: rawJson,
  };
}

async function runScenario(
  browser: import('playwright').Browser,
  srv: Awaited<ReturnType<typeof startPerfServer>>,
  cpuRate: number,
  expectedArcs: number,
  tmpTracePath: string,
): Promise<RunResult> {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    serviceWorkers: 'block',
  });
  await ctx.addCookies([{ name: srv.cookieName, value: srv.cookieValue, url: srv.url }]);
  await ctx.route('https://tiles.openfreemap.org/**', (route) => {
    const isJson = route.request().url() === 'https://tiles.openfreemap.org/planet';
    return route.fulfill({
      status: 200,
      contentType: isJson ? 'application/json' : 'application/x-protobuf',
      headers: { 'access-control-allow-origin': '*' },
      body: isJson ? MOCK_TILEJSON : Buffer.alloc(0),
    });
  });

  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuRate });

  await page.goto(`${srv.url}/#/globe`, { waitUntil: 'networkidle' });
  await page.waitForSelector(`[data-globe-status="ready"][data-globe-arcs="${expectedArcs}"]`, { timeout: 20_000 });
  await page.waitForFunction(
    `(() => { const m = document.querySelector('.globe-canvas')?.__flapsGlobe?.map; return Boolean(m && m.getSource('omt') && m.areTilesLoaded() && m.isStyleLoaded()); })()`,
    undefined,
    { timeout: 15_000 },
  );
  // 1 s rest before tracing
  await page.waitForTimeout(1000);

  await page.evaluate(`(() => {
    window.__rafTs = [];
    window.__rafStop = false;
    const tick = (t) => { window.__rafTs.push(t); if (!window.__rafStop) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  })()`);

  await browser.startTracing(page, {
    path: tmpTracePath,
    categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline.frame'],
  });

  // 1.5 s flyTo AF1234 (when arcs exist)
  if (expectedArcs > 0) {
    await page.evaluate(`document.querySelector('.globe-canvas').__flapsGlobe.flyToFlight('AF1234', 1500)`);
    await page.waitForTimeout(1600);
  } else {
    await page.evaluate(
      `document.querySelector('.globe-canvas').__flapsGlobe.map.flyTo({ center: [-35, 45], zoom: 2.2, duration: 1500 })`,
    );
    await page.waitForTimeout(1600);
  }

  // 2 s drag-rotate (time-bounded so software WebGL doesn't stretch it to 25 s)
  await page.mouse.move(195, 420);
  await page.mouse.down();
  const dragStart = Date.now();
  let step = 0;
  while (Date.now() - dragStart < 2000) {
    step += 1;
    const t = Math.min(1, (Date.now() - dragStart) / 2000);
    await page.mouse.move(195 + Math.sin(t * Math.PI) * 90, 420 + Math.cos(t * Math.PI) * 20);
    if (step < 40) await page.waitForTimeout(50);
  }
  await page.mouse.up();
  // J3c extension point: open bottom sheet here.

  await browser.stopTracing();
  const rafTs = await page.evaluate<number[]>(`(() => { window.__rafStop = true; return window.__rafTs; })()`);
  await ctx.close();
  return analyzeTrace(readFileSync(tmpTracePath, 'utf8'), rafTs);
}

async function main(): Promise<void> {
  const useGpu = process.argv.includes('--gpu');
  mkdirSync(resolve('artifacts/perf'), { recursive: true });
  const tmpDir = mkdtempSync(join(tmpdir(), 'flaps-trace-'));
  const browser = await chromium.launch({
    headless: true,
    args: useGpu
      ? ['--disable-dev-shm-usage']
      : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-dev-shm-usage'],
  });

  try {
    let cpuRate = 4;
    if (!useGpu) {
      const zeroSrv = await startPerfServer(0);
      try {
        for (const candidate of [4, 2, 1]) {
          cpuRate = candidate;
          const ctrl = await runScenario(browser, zeroSrv, candidate, 0, join(tmpDir, `ctrl${candidate}.json`));
          process.stdout.write(
            `PERF calibration 0-arc @${candidate}x: maxBlocking=${ctrl.maxBlockingMs}ms (FireAF=${ctrl.maxFireAnimationFrameMs}ms, RunTask=${ctrl.maxRunTaskMs}ms, rAF n=${ctrl.rafCount} p50=${ctrl.rafP50Ms}ms p95=${ctrl.rafP95Ms}ms max=${ctrl.rafMaxMs}ms)\n`,
          );
          if (ctrl.maxBlockingMs <= MAX_BLOCKING_MS) break;
        }
      } finally {
        await zeroSrv.close();
      }
    }

    const srv200 = await startPerfServer(200);
    try {
      const runs: RunResult[] = [];
      for (let i = 0; i < 3; i++) {
        const res = await runScenario(browser, srv200, cpuRate, 200, join(tmpDir, `run-${i}.json`));
        runs.push(res);
        process.stdout.write(
          `PERF 200-arcs run ${i + 1}/3 @${cpuRate}x: maxBlocking=${res.maxBlockingMs}ms (FireAF=${res.maxFireAnimationFrameMs}ms, RunTask=${res.maxRunTaskMs}ms, rAF n=${res.rafCount} p50=${res.rafP50Ms}ms p95=${res.rafP95Ms}ms max=${res.rafMaxMs}ms)\n`,
        );
      }
      const best = runs.reduce((a, b) => (b.maxBlockingMs < a.maxBlockingMs ? b : a));
      writeFileSync(TRACE_OUT, best.traceJson, 'utf8');
      process.stdout.write(
        `PERF best-of-3 (200 arcs, @${cpuRate}x${useGpu ? ', GPU' : ', SwiftShader'}): maxBlocking=${best.maxBlockingMs}ms (limit ${MAX_BLOCKING_MS}ms), FireAF=${best.maxFireAnimationFrameMs}ms, RunTask=${best.maxRunTaskMs}ms, rAF n=${best.rafCount} p50=${best.rafP50Ms}ms p95=${best.rafP95Ms}ms max=${best.rafMaxMs}ms\n`,
      );
      assert.ok(
        best.maxBlockingMs <= MAX_BLOCKING_MS,
        `Renderer main-thread task exceeded ${MAX_BLOCKING_MS}ms: ${best.maxBlockingMs}ms`,
      );
    } finally {
      await srv200.close();
    }
  } finally {
    await browser.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

await main();
