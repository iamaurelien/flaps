import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build } from 'vite';

interface ViteManifestEntry {
  file: string;
  css?: string[];
  assets?: string[];
}

const DIST_DIR = resolve('dist/web');
const MANIFEST_PATH = join(DIST_DIR, '.vite', 'manifest.json');

const STATIC_SHELL_URLS = [
  '/',
  '/manifest.webmanifest',
  '/icons/favicon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
];

function collectPrecacheUrls(manifestRaw: string): string[] {
  const manifest = JSON.parse(manifestRaw) as Record<string, ViteManifestEntry>;
  const urls = new Set<string>(STATIC_SHELL_URLS);

  for (const entry of Object.values(manifest)) {
    if (entry.file) urls.add(`/${entry.file.replace(/^\/+/, '')}`);
    for (const css of entry.css ?? []) urls.add(`/${css.replace(/^\/+/, '')}`);
    for (const asset of entry.assets ?? []) urls.add(`/${asset.replace(/^\/+/, '')}`);
  }

  return [...urls].sort();
}

async function main(): Promise<void> {
  if (!existsSync(MANIFEST_PATH)) {
    throw new Error(`Missing Vite manifest at ${MANIFEST_PATH}. Run vite build first.`);
  }

  const manifestRaw = readFileSync(MANIFEST_PATH, 'utf8');
  const precacheUrls = collectPrecacheUrls(manifestRaw);
  const version = createHash('sha256').update(manifestRaw).update(precacheUrls.join('\n')).digest('hex').slice(0, 16);

  await build({
    configFile: false,
    logLevel: 'silent',
    define: {
      __CACHE_VERSION__: JSON.stringify(version),
      __PRECACHE_URLS__: JSON.stringify(precacheUrls),
    },
    build: {
      outDir: DIST_DIR,
      emptyOutDir: false,
      sourcemap: false,
      minify: true,
      lib: {
        entry: resolve('src/sw/sw.ts'),
        formats: ['iife'],
        name: 'FlapsSW',
        fileName: () => 'sw.js',
      },
    },
  });

  process.stdout.write(`Built dist/web/sw.js (version=${version}, precache=${precacheUrls.length} URLs)\n`);
}

await main();
