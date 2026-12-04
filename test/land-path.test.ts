import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { LAND_PATH, LAND_UNIT_DEGREES } from '../src/shared/landPath.ts';

/** Parse le chemin relatif généré (M, l, z) en anneaux de points absolus. */
function parseRings(d: string): [number, number][][] {
  const rings: [number, number][][] = [];
  for (const chunk of d.split('z')) {
    if (!chunk) continue;
    const m = /^M(-?\d+) (-?\d+)l(.*)$/.exec(chunk);
    if (!m) throw new Error(`chemin inattendu : ${chunk.slice(0, 30)}`);
    let x = Number(m[1]);
    let y = Number(m[2]);
    const ring: [number, number][] = [[x, y]];
    const nums = (m[3] ?? '').match(/-?\d+/g)?.map(Number) ?? [];
    for (let i = 0; i + 1 < nums.length; i += 2) {
      x += nums[i] as number;
      y += nums[i + 1] as number;
      ring.push([x, y]);
    }
    rings.push(ring);
  }
  return rings;
}

describe('landPath (Natural Earth 110 m, quantifié à 0,5°)', () => {
  it('reste sous le budget de 20 Ko gzip (cible bien plus bas)', () => {
    const gz = gzipSync(LAND_PATH).length;
    expect(gz).toBeLessThan(20 * 1024);
    expect(gz).toBeLessThan(8 * 1024);
  });

  it('ne contient que des commandes M, l, z et des entiers', () => {
    expect(LAND_PATH).toMatch(/^[Mlz\d\s-]+$/);
    expect(LAND_UNIT_DEGREES).toBe(0.5);
  });

  it('décrit des dizaines de masses terrestres, toutes dans la grille 720×360', () => {
    const rings = parseRings(LAND_PATH);
    expect(rings.length).toBeGreaterThan(50);
    for (const ring of rings) {
      expect(ring.length).toBeGreaterThanOrEqual(3);
      for (const [x, y] of ring) {
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(720);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(360);
      }
    }
  });

  it('place des repères connus sur la terre ferme (point dans un anneau)', () => {
    const rings = parseRings(LAND_PATH);
    const inRing = (px: number, py: number, ring: [number, number][]): boolean => {
      let inside = false;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i] as [number, number];
        const [xj, yj] = ring[j] as [number, number];
        if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
      }
      return inside;
    };
    const onLand = (lon: number, lat: number) =>
      rings.some((r) => inRing((lon + 180) / LAND_UNIT_DEGREES, (90 - lat) / LAND_UNIT_DEGREES, r));
    expect(onLand(2.35, 48.85)).toBe(true); // Paris
    expect(onLand(-105, 39.7)).toBe(true); // Denver
    expect(onLand(138.5, 36.5)).toBe(true); // Japon, Honshu
    expect(onLand(147, -33)).toBe(true); // Australie
    expect(onLand(-30, 0)).toBe(false); // Atlantique
    expect(onLand(-150, 0)).toBe(false); // Pacifique
  });
});
