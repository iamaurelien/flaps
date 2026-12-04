import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { gzipSync } from 'node:zlib';

export interface ViteManifestEntry {
  file: string;
  name?: string;
  src?: string;
  isEntry?: boolean;
  isDynamicEntry?: boolean;
  isWorker?: boolean;
  imports?: string[];
  dynamicImports?: string[];
  css?: string[];
  assets?: string[];
}

const DIST_DIR = resolve('dist/web');
const SW_PATH = join(DIST_DIR, 'sw.js');
const MANIFEST_PATH = join(DIST_DIR, '.vite', 'manifest.json');
const MAX_INITIAL_JS_GZIP_BYTES = 150 * 1024;
const MAX_GLOBE_CHUNK_GZIP_BYTES = 450 * 1024;
const MAX_WORKER_GZIP_BYTES = 175 * 1024;

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`verify-sw failed: ${msg}`);
}

export function collectInitialJsFiles(manifest: Record<string, ViteManifestEntry>): string[] {
  const visitedKeys = new Set<string>();
  const jsFiles = new Set<string>();

  const visit = (key: string): void => {
    if (visitedKeys.has(key)) return;
    visitedKeys.add(key);
    const entry = manifest[key];
    if (!entry) return;
    if (entry.file.endsWith('.js')) jsFiles.add(entry.file);
    for (const imp of entry.imports ?? []) {
      visit(imp);
    }
  };

  for (const [key, entry] of Object.entries(manifest)) {
    if (entry.isEntry) visit(key);
  }

  return [...jsFiles].sort();
}

export function measureInitialJsGzip(distDir: string, manifest: Record<string, ViteManifestEntry>): number {
  const files = collectInitialJsFiles(manifest);
  assert(files.length > 0, 'no entry JS bundle found in .vite/manifest.json');
  let totalGzip = 0;
  for (const relFile of files) {
    const gz = gzipSync(readFileSync(join(distDir, relFile)));
    totalGzip += gz.length;
  }
  return totalGzip;
}

export function collectDynamicChunkJsFiles(manifest: Record<string, ViteManifestEntry>): string[] {
  const initialSet = new Set(collectInitialJsFiles(manifest));
  const visited = new Set<string>();
  const jsFiles = new Set<string>();
  const visit = (key: string): void => {
    if (visited.has(key)) return;
    visited.add(key);
    const entry = manifest[key];
    if (!entry) return;
    if (entry.file.endsWith('.js') && !initialSet.has(entry.file)) jsFiles.add(entry.file);
    for (const imp of entry.imports ?? []) visit(imp);
  };
  for (const [key, entry] of Object.entries(manifest)) if (entry.isDynamicEntry) visit(key);
  return [...jsFiles].sort();
}

export function collectWorkerJsFiles(manifest: Record<string, ViteManifestEntry>): string[] {
  return Object.entries(manifest)
    .filter(([k, e]) => e.file.endsWith('.js') && (e.isWorker || k.includes('worker') || e.file.includes('worker')))
    .map(([, e]) => e.file)
    .sort();
}

export function measureFilesGzip(distDir: string, relFiles: readonly string[]): number {
  return relFiles.reduce((sum, f) => sum + gzipSync(readFileSync(join(distDir, f))).length, 0);
}

function collectExpectedUrls(manifest: Record<string, ViteManifestEntry>): string[] {
  const expected = new Set<string>([
    '/',
    '/manifest.webmanifest',
    '/icons/favicon.svg',
    '/icons/icon-192.png',
    '/icons/icon-512.png',
    '/icons/icon-maskable-512.png',
    '/icons/apple-touch-icon.png',
  ]);
  for (const entry of Object.values(manifest)) {
    if (entry.file) expected.add(`/${entry.file.replace(/^\/+/, '')}`);
    for (const css of entry.css ?? []) expected.add(`/${css.replace(/^\/+/, '')}`);
    for (const asset of entry.assets ?? []) expected.add(`/${asset.replace(/^\/+/, '')}`);
  }
  return [...expected].sort();
}

function checkInitialJsBundle(manifest: Record<string, ViteManifestEntry>): number {
  const totalGzip = measureInitialJsGzip(DIST_DIR, manifest);
  assert(
    totalGzip <= MAX_INITIAL_JS_GZIP_BYTES,
    `initial JS gzip size ${totalGzip} bytes exceeds limit ${MAX_INITIAL_JS_GZIP_BYTES} bytes`,
  );
  return totalGzip;
}

async function verifySwBehavior(swSource: string, expectedUrls: readonly string[]): Promise<void> {
  const listeners = new Map<string, Array<(event: unknown) => void>>();
  const cachedByStore = new Map<string, Map<string, Response>>();

  const cachesMock = {
    open: async (name: string) => {
      let store = cachedByStore.get(name);
      if (!store) {
        store = new Map();
        cachedByStore.set(name, store);
      }
      return {
        addAll: async (urls: string[]) => {
          for (const url of urls) {
            store.set(url, new Response(`cached:${url}`, { status: 200 }));
          }
        },
        match: async (req: string | { url: string }) => {
          const key = typeof req === 'string' ? req : new URL(req.url).pathname;
          return store.get(key);
        },
      };
    },
    keys: async () => [...cachedByStore.keys()],
    delete: async (name: string) => cachedByStore.delete(name),
  };

  let skipWaitingCalled = false;
  const shown: string[] = [];
  const opened: string[] = [];
  const selfMock = {
    location: new URL('https://example.com/sw.js'),
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    skipWaiting: async () => {
      skipWaitingCalled = true;
    },
    registration: { showNotification: async (title: string) => void shown.push(title) },
    clients: {
      claim: async () => {},
      matchAll: async () => [],
      openWindow: async (url: string) => void opened.push(url),
    },
  };

  const sandbox = {
    self: selfMock,
    caches: cachesMock,
    URL,
    Response,
    fetch: async () => {
      throw new Error('offline');
    },
  };

  runInNewContext(swSource, sandbox);

  // 1. Run install event and verify precache + no automatic skipWaiting.
  const installTasks: Promise<unknown>[] = [];
  for (const fn of listeners.get('install') ?? []) {
    fn({ waitUntil: (p: Promise<unknown>) => installTasks.push(p) });
  }
  await Promise.all(installTasks);
  assert(!skipWaitingCalled, 'install must not call skipWaiting() automatically');

  const stores = [...cachedByStore.values()];
  assert(stores.length === 1, `expected 1 cache store after install, got ${stores.length}`);
  const cachedUrls = [...(stores[0]?.keys() ?? [])];

  for (const url of expectedUrls) {
    assert(cachedUrls.includes(url), `missing precache URL in sw.js: ${url}`);
  }
  for (const url of cachedUrls) {
    assert(!url.startsWith('/api') && url !== '/healthz', `forbidden API URL in precache: ${url}`);
    assert(url.startsWith('/') && !/^https?:\/\//i.test(url), `cross-origin URL forbidden in precache: ${url}`);
    assert(!url.includes('/planet'), `tile URL forbidden in precache: ${url}`);
  }

  // 2. Verify /api/* and /healthz are completely bypassed.
  const fetchHandlers = listeners.get('fetch') ?? [];
  assert(fetchHandlers.length === 1, 'expected 1 fetch listener');

  for (const path of ['/api/me', '/api/auth/status', '/healthz']) {
    let responded = false;
    fetchHandlers[0]?.({
      request: { url: `https://example.com${path}`, method: 'GET', mode: 'cors' },
      respondWith: () => {
        responded = true;
      },
    });
    assert(!responded, `SW must bypass ${path} without calling respondWith`);
  }

  // 3. Verify offline navigation falls back to cached '/' app shell.
  let navResponse: Promise<Response> | undefined;
  fetchHandlers[0]?.({
    request: { url: 'https://example.com/#/flights', method: 'GET', mode: 'navigate' },
    respondWith: (p: Promise<Response>) => {
      navResponse = p;
    },
  });
  assert(navResponse, 'SW must handle offline navigate requests');
  const resolved = await navResponse;
  assert(resolved?.status === 200, `offline shell fallback returned ${resolved?.status}`);
  assert((await resolved?.text()) === 'cached:/', 'offline navigation did not return cached "/" shell');

  // 4. Verify SKIP_WAITING message triggers skipWaiting().
  for (const fn of listeners.get('message') ?? []) {
    fn({ data: { type: 'SKIP_WAITING' } });
  }
  assert(skipWaitingCalled, 'SKIP_WAITING message did not invoke skipWaiting()');

  // 5. Verify push fallback & notificationclick handlers.
  const tasks: Promise<unknown>[] = [];
  const nav = 'https://example.com/#/flights/test-id';
  for (const fn of listeners.get('push') ?? []) {
    fn({
      data: { json: () => ({ web_push: 8030, notification: { title: 'AF1234', body: 'OK', navigate: nav } }) },
      waitUntil: (p: Promise<unknown>) => tasks.push(p),
    });
  }
  let closed = false;
  for (const fn of listeners.get('notificationclick') ?? []) {
    fn({
      notification: {
        data: { navigate: nav },
        close: () => {
          closed = true;
        },
      },
      waitUntil: (p: Promise<unknown>) => tasks.push(p),
    });
  }
  await Promise.all(tasks);
  assert(shown[0] === 'AF1234' && closed && opened[0] === nav, 'SW push/notificationclick fallback failed');
}

async function main(): Promise<void> {
  assert(existsSync(MANIFEST_PATH), `missing ${MANIFEST_PATH}`);
  assert(existsSync(SW_PATH), `missing ${SW_PATH}`);

  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as Record<string, ViteManifestEntry>;
  const expectedUrls = collectExpectedUrls(manifest);
  const swSource = readFileSync(SW_PATH, 'utf8');
  await verifySwBehavior(swSource, expectedUrls);
  const jsGzipBytes = checkInitialJsBundle(manifest);

  for (const f of collectInitialJsFiles(manifest)) {
    assert(!/maplibre|globe/i.test(f), `globe chunk in initial JS: ${f}`);
  }
  const dynamicFiles = collectDynamicChunkJsFiles(manifest);
  const workerFiles = collectWorkerJsFiles(manifest);
  assert(dynamicFiles.length > 0 && workerFiles.length > 0, 'missing lazy globe or worker chunk in manifest');
  const globeGzip = measureFilesGzip(DIST_DIR, dynamicFiles);
  const workerGzip = measureFilesGzip(DIST_DIR, workerFiles);
  assert(globeGzip <= MAX_GLOBE_CHUNK_GZIP_BYTES, `globe chunk ${globeGzip}B > ${MAX_GLOBE_CHUNK_GZIP_BYTES}B`);
  assert(workerGzip <= MAX_WORKER_GZIP_BYTES, `worker ${workerGzip}B > ${MAX_WORKER_GZIP_BYTES}B`);

  process.stdout.write(
    `SW verification passed (${expectedUrls.length} precached URLs, 0 /api cached, offline shell OK, initial JS ${(jsGzipBytes / 1024).toFixed(2)} KiB gzip, globe chunk ${(globeGzip / 1024).toFixed(2)} KiB gzip, worker ${(workerGzip / 1024).toFixed(2)} KiB gzip).\n`,
  );
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  await main();
}
