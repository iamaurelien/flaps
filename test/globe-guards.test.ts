import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GLOBE_MAX_ZOOM, validateTileJson } from '../src/web/globe/basemap.ts';

const SRC_DIR = resolve('src');
const FORBIDDEN_MAP_API = /\b(cameraForBounds|maxBounds|setMaxBounds|fitBounds|setRTLTextPlugin)\b/;
const OPENFREEMAP_URL = /https?:\/\/[^\s'"]*openfreemap\.org/i;

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    return e.isDirectory() ? walk(full) : e.isFile() ? [full] : [];
  });
}

describe('globe guards', () => {
  it('forbids cameraForBounds, maxBounds, setMaxBounds, fitBounds, and setRTLTextPlugin in src/**', () => {
    const hits = walk(SRC_DIR)
      .filter((f) => /\.(ts|tsx|js|mjs)$/.test(f))
      .flatMap((f) => {
        const m = readFileSync(f, 'utf8').match(FORBIDDEN_MAP_API);
        return m ? [`${relative(SRC_DIR, f)}: ${m[0]}`] : [];
      });
    expect(hits).toEqual([]);
  });

  it('restricts OpenFreeMap URLs to src/web/globe/ and CSP middleware', () => {
    const hits = walk(SRC_DIR).filter((f) => {
      if (!/\.(ts|tsx|js|mjs)$/.test(f) || f.endsWith('.test.ts')) return false;
      const rel = relative(SRC_DIR, f).replace(/\\/g, '/');
      return (
        !rel.startsWith('web/globe/') &&
        rel !== 'server/http/middleware.ts' &&
        OPENFREEMAP_URL.test(readFileSync(f, 'utf8'))
      );
    });
    expect(hits).toEqual([]);
  });

  it('never bundles airports.json or YPPH into dist/web and validates TileJSON strictly', () => {
    const assetsDir = resolve('dist/web/assets');
    if (existsSync(assetsDir)) {
      const leaks = walk(assetsDir).filter(
        (f) => f.endsWith('.js') && /airports\.json|"YPPH"/.test(readFileSync(f, 'utf8')),
      );
      expect(leaks).toEqual([]);
    }
    expect(
      validateTileJson({
        tiles: ['https://tiles.openfreemap.org/planet/20260101_001001_pt/{z}/{x}/{y}.pbf'],
        minzoom: 0,
        maxzoom: 14,
        attribution: '<script>alert(1)</script>',
      }),
    ).toEqual({
      tiles: ['https://tiles.openfreemap.org/planet/20260101_001001_pt/{z}/{x}/{y}.pbf'],
      minzoom: 0,
      maxzoom: GLOBE_MAX_ZOOM,
    });
    expect(() => validateTileJson({ tiles: ['https://evil.example/planet/0/0/0.pbf'] })).toThrow();
    expect(() => validateTileJson({ tiles: ['https://tiles.openfreemap.org/fonts/foo.pbf'] })).toThrow();
  });
});
