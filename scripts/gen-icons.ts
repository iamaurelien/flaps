import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const ICONS_DIR = resolve('src/web/public/icons');
const SVG_PATH = join(ICONS_DIR, 'favicon.svg');

interface IconSpec {
  filename: string;
  size: number;
  insetRatio: number;
}

const SPECS: readonly IconSpec[] = [
  { filename: 'icon-192.png', size: 192, insetRatio: 0 },
  { filename: 'icon-512.png', size: 512, insetRatio: 0 },
  // Maskable icons require key artwork within the inner 80% safe zone.
  { filename: 'icon-maskable-512.png', size: 512, insetRatio: 0.14 },
  { filename: 'apple-touch-icon.png', size: 180, insetRatio: 0.04 },
];

function buildHtml(svg: string, size: number, insetRatio: number): string {
  const pad = Math.round(size * insetRatio);
  const inner = size - pad * 2;
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      html, body { margin: 0; padding: 0; width: ${size}px; height: ${size}px; background: #0C0F13; overflow: hidden; }
      .wrap { width: ${size}px; height: ${size}px; display: flex; align-items: center; justify-content: center; }
      svg { width: ${inner}px; height: ${inner}px; display: block; }
    </style>
  </head>
  <body><div class="wrap">${svg}</div></body>
</html>`;
}

async function main(): Promise<void> {
  mkdirSync(ICONS_DIR, { recursive: true });
  const svg = readFileSync(SVG_PATH, 'utf8');
  const browser = await chromium.launch({
    headless: true,
    args: ['--disable-dev-shm-usage', '--disable-gpu'],
  });

  try {
    const context = await browser.newContext({ deviceScaleFactor: 1 });
    const page = await context.newPage();

    for (const spec of SPECS) {
      await page.setViewportSize({ width: spec.size, height: spec.size });
      await page.setContent(buildHtml(svg, spec.size, spec.insetRatio), { waitUntil: 'load' });
      const outPath = join(ICONS_DIR, spec.filename);
      await page.screenshot({ path: outPath, type: 'png' });
      process.stdout.write(`Generated ${spec.filename} (${spec.size}x${spec.size})\n`);
    }

    await context.close();
  } finally {
    await browser.close();
  }
}

await main();
