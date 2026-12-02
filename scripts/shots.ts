import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, resolve } from 'node:path';
import { chromium } from 'playwright';

const DIST_DIR = resolve('dist/web');
const OUT_DIR = resolve('docs/screenshots/j1');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

function startStaticServer(): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolvePromise) => {
    const server = createServer((req, res) => {
      const rawPath = (req.url ?? '/').split('?')[0] ?? '/';
      const rel = rawPath === '/' ? 'index.html' : rawPath.replace(/^\/+/, '');
      const fullPath = resolve(DIST_DIR, rel);
      if (!fullPath.startsWith(DIST_DIR)) {
        res.writeHead(403).end();
        return;
      }
      try {
        if (statSync(fullPath).isFile()) {
          const type = MIME[extname(fullPath)] ?? 'application/octet-stream';
          res.writeHead(200, { 'Content-Type': type }).end(readFileSync(fullPath));
          return;
        }
      } catch {
        // Fall through to 404.
      }
      res.writeHead(404).end();
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolvePromise({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

interface ShotSpec {
  name: string;
  hash: string;
  authenticated: boolean;
}

const SHOTS: readonly ShotSpec[] = [
  { name: 'auth', hash: '#/flights', authenticated: false },
  { name: 'flights', hash: '#/flights', authenticated: true },
  { name: 'globe', hash: '#/globe', authenticated: true },
  { name: 'passport', hash: '#/passport', authenticated: true },
  { name: 'settings', hash: '#/settings', authenticated: true },
];

const THEMES = ['dark', 'light'] as const;

async function main(): Promise<void> {
  mkdirSync(OUT_DIR, { recursive: true });
  const server = await startStaticServer();
  const browser = await chromium.launch({
    headless: true,
    args: ['--disable-dev-shm-usage', '--disable-gpu'],
  });

  try {
    for (const theme of THEMES) {
      const context = await browser.newContext({
        viewport: { width: 375, height: 812 },
        deviceScaleFactor: 2,
        colorScheme: theme,
        reducedMotion: 'reduce',
      });
      const externalRequests: string[] = [];

      for (const shot of SHOTS) {
        const page = await context.newPage();
        page.on('request', (req) => {
          const u = req.url();
          if (!u.startsWith(server.url) && !u.startsWith('data:') && !u.startsWith('about:')) {
            externalRequests.push(u);
          }
        });

        await page.route('**/api/**', async (route) => {
          const url = new URL(route.request().url());
          if (url.pathname === '/api/auth/status') {
            await route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({ initialized: true, authenticated: shot.authenticated }),
            });
            return;
          }
          if (url.pathname === '/api/me' && shot.authenticated) {
            await route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({
                user: { id: 'u1', displayName: 'Pilote' },
                credentialId: 'c1',
                provider: 'fake',
              }),
            });
            return;
          }
          await route.fulfill({ status: 404, body: '{}' });
        });

        await page.setViewportSize({ width: 375, height: 812 });
        await page.goto(`${server.url}/${shot.hash}`, { waitUntil: 'networkidle' });
        if (shot.authenticated) {
          await page.waitForSelector('.tabbar');
        } else {
          await page.waitForSelector('.auth-wordmark');
        }
        await page.evaluate('document.fonts.ready');

        const overflow375 = await page.evaluate<{ scrollWidth: number; innerWidth: number }>(
          '({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth })',
        );
        if (overflow375.scrollWidth > overflow375.innerWidth) {
          throw new Error(
            `Horizontal overflow at 375px on ${shot.name}-${theme}: ${overflow375.scrollWidth} > ${overflow375.innerWidth}`,
          );
        }

        const outPath = join(OUT_DIR, `${shot.name}-${theme}.png`);
        await page.screenshot({ path: outPath, fullPage: true });

        await page.setViewportSize({ width: 390, height: 844 });
        const overflow390 = await page.evaluate<{ scrollWidth: number; innerWidth: number }>(
          '({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth })',
        );
        if (overflow390.scrollWidth > overflow390.innerWidth) {
          throw new Error(
            `Horizontal overflow at 390px on ${shot.name}-${theme}: ${overflow390.scrollWidth} > ${overflow390.innerWidth}`,
          );
        }

        await page.close();
        process.stdout.write(`Captured ${shot.name}-${theme}.png (375px & 390px overflow OK)\n`);
      }

      if (externalRequests.length > 0) {
        throw new Error(`Unexpected external requests: ${externalRequests.join(', ')}`);
      }
      await context.close();
    }
  } finally {
    await browser.close();
    await server.close();
  }
}

await main();
