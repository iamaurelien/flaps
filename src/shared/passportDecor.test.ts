import { describe, expect, it } from 'vitest';
import { guillocheFamilies, guillocheTile, microTextTile, ROSETTES, rosettePath } from './passportDecor.ts';

function numbers(d: string): number[] {
  return (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
}

describe('guilloche', () => {
  it('produit 3 familles (turquoise, or, violet) dans la plage demandée', () => {
    const families = guillocheFamilies();
    expect(families.map((f) => f.tone)).toEqual(['teal', 'gold', 'violet']);
    for (const f of families) {
      expect(f.opacity).toBeGreaterThanOrEqual(0.1);
      expect(f.opacity).toBeLessThanOrEqual(0.25);
      expect(f.strokeWidth).toBeGreaterThanOrEqual(0.4);
      expect(f.strokeWidth).toBeLessThanOrEqual(0.8);
      expect(f.d.startsWith('M')).toBe(true);
    }
  });

  it('est déterministe (aucun hasard) et distinct d’une famille à l’autre', () => {
    const a = guillocheFamilies();
    const b = guillocheFamilies();
    expect(a).toEqual(b);
    expect(new Set(a.map((f) => f.d)).size).toBe(3);
  });

  it('se raccorde horizontalement : première et dernière abscisse de chaque ligne = bords de la tuile', () => {
    for (const f of guillocheFamilies()) {
      const subpaths = f.d.split('M').filter(Boolean);
      for (const sub of subpaths) {
        const pts = sub.split('L').map((p) => p.trim().split(' ').map(Number));
        expect(pts[0]?.[0]).toBe(0);
        expect(pts[pts.length - 1]?.[0]).toBe(f.width);
        // même ordonnée aux deux bords : l'onde a un nombre entier de périodes
        expect(Math.abs((pts[0]?.[1] ?? 0) - (pts[pts.length - 1]?.[1] ?? 0))).toBeLessThan(0.11);
      }
    }
  });

  it('couvre la tuile avec lines+2 sous-chemins (k = -1 … lines) pour le raccord vertical', () => {
    const d = guillocheTile({ width: 40, height: 20, lines: 4, waves: [1, 2], amplitude: [1, 1], phaseStep: 0.3 });
    expect(d.split('M').length - 1).toBe(6);
  });

  it('reste compact : moins de 14 Ko de chemin au total', () => {
    const total = guillocheFamilies().reduce((n, f) => n + f.d.length, 0);
    expect(total).toBeLessThan(14_000);
  });
});

describe('rosette', () => {
  it('est une courbe fermée contenue dans son rayon', () => {
    for (const { spec } of ROSETTES) {
      const d = rosettePath(spec);
      expect(d.endsWith('Z')).toBe(true);
      const pts = numbers(d);
      for (let i = 0; i < pts.length; i += 2) {
        expect(Math.hypot(pts[i] as number, pts[i + 1] as number)).toBeLessThanOrEqual(spec.radius + 0.2);
      }
      // fermée : premier et dernier points confondus
      expect(Math.abs((pts[0] ?? 0) - (pts[pts.length - 2] ?? 1))).toBeLessThan(0.2);
      expect(Math.abs((pts[1] ?? 0) - (pts[pts.length - 1] ?? 1))).toBeLessThan(0.2);
    }
  });

  it('est déterministe', () => {
    const first = ROSETTES[0];
    expect(rosettePath(first?.spec as never)).toBe(rosettePath(first?.spec as never));
  });
});

describe('micro-texte', () => {
  it('répète le motif sans espace final', () => {
    expect(microTextTile('FLAPS · CARNET DE VOL ·', 3)).toBe(
      'FLAPS · CARNET DE VOL · FLAPS · CARNET DE VOL · FLAPS · CARNET DE VOL ·',
    );
  });
});
