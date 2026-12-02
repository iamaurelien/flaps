import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { collectInitialJsFiles, measureInitialJsGzip, type ViteManifestEntry } from '../scripts/verify-sw.ts';

describe('verify-sw initial JS measurement', () => {
  it('includes entry chunks and static imports while excluding dynamic imports', () => {
    const manifest: Record<string, ViteManifestEntry> = {
      'index.html': {
        file: 'assets/index-entry.js',
        isEntry: true,
        imports: ['_vendor-shared.js'],
        dynamicImports: ['src/web/globe/maplibre.ts'],
        css: ['assets/index.css'],
      },
      '_vendor-shared.js': {
        file: 'assets/vendor-shared.js',
        imports: ['_cycle-a.js'],
      },
      '_cycle-a.js': {
        file: 'assets/cycle-a.js',
        imports: ['_vendor-shared.js'],
      },
      'src/web/globe/maplibre.ts': {
        file: 'assets/maplibre-lazy.js',
      },
      'assets/unused-worker.js': {
        file: 'assets/unused-worker.js',
      },
    };

    expect(collectInitialJsFiles(manifest)).toEqual([
      'assets/cycle-a.js',
      'assets/index-entry.js',
      'assets/vendor-shared.js',
    ]);
  });

  it('measures gzip bytes of entry chunks only, ignoring large lazy chunks on disk', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'flaps-bundle-'));
    try {
      mkdirSync(join(tmpDir, 'assets'), { recursive: true });
      writeFileSync(join(tmpDir, 'assets', 'index-entry.js'), 'export const ok = true;\n');
      writeFileSync(join(tmpDir, 'assets', 'maplibre-lazy.js'), Buffer.alloc(400_000, 0x61));

      const manifest: Record<string, ViteManifestEntry> = {
        'index.html': {
          file: 'assets/index-entry.js',
          isEntry: true,
          dynamicImports: ['src/web/globe/maplibre.ts'],
        },
        'src/web/globe/maplibre.ts': {
          file: 'assets/maplibre-lazy.js',
        },
      };

      const gzipBytes = measureInitialJsGzip(tmpDir, manifest);
      expect(gzipBytes).toBeGreaterThan(0);
      expect(gzipBytes).toBeLessThan(200);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
