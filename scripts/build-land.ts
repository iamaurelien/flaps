import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Régénère `src/shared/landPath.ts` (silhouette des continents de la carte du passeport).
 *
 * Usage (manuel, jamais en CI ni au build) :
 *   node scripts/build-land.ts [chemin/vers/ne_110m_land.geojson]
 * Sans argument, le fichier est téléchargé depuis le dépôt Natural Earth (domaine public).
 *
 * Étapes : anneaux extérieurs et intérieurs → projection equirectangulaire en demi-degrés
 * (x = (lon+180)×2, y = (90−lat)×2, grille 720×360) → simplification Douglas-Peucker →
 * quantification entière → suppression des doublons et des anneaux minuscules → chemin SVG relatif.
 */

const SOURCE_URL = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_110m_land.geojson';
const OUT_PATH = resolve('src/shared/landPath.ts');
/** Une unité de la grille = 0,5°. */
const UNITS_PER_DEGREE = 2;
/** Tolérance de simplification, en unités de grille (0,5 unité = 0,25°). */
const TOLERANCE = 0.5;
/** Anneaux plus petits que cette aire (unités de grille²) : ignorés. */
const MIN_AREA = 1.5;

type Ring = [number, number][];
interface Geometry {
  type: 'Polygon' | 'MultiPolygon';
  coordinates: number[][][] | number[][][][];
}

function perpendicularDistance(p: [number, number], a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function douglasPeucker(points: Ring, tolerance: number): Ring {
  if (points.length < 3) return points;
  const first = points[0] as [number, number];
  const last = points[points.length - 1] as [number, number];
  let maxDist = 0;
  let index = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const d = perpendicularDistance(points[i] as [number, number], first, last);
    if (d > maxDist) {
      maxDist = d;
      index = i;
    }
  }
  if (maxDist <= tolerance) return [first, last];
  const left = douglasPeucker(points.slice(0, index + 1), tolerance);
  const right = douglasPeucker(points.slice(index), tolerance);
  return [...left.slice(0, -1), ...right];
}

function ringArea(ring: Ring): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i] as [number, number];
    const [x2, y2] = ring[(i + 1) % ring.length] as [number, number];
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}

function processRing(lonLat: number[][]): Ring | null {
  // le dernier point GeoJSON répète le premier : il est retiré, `z` ferme le chemin
  const open = lonLat.slice(0, -1);
  const grid: Ring = open.map(([lon, lat]) => [
    ((lon as number) + 180) * UNITS_PER_DEGREE,
    (90 - (lat as number)) * UNITS_PER_DEGREE,
  ]);
  // anneau fermé pour DP (premier = dernier), simplifié en deux moitiés pour ne pas écraser la boucle
  const mid = Math.floor(grid.length / 2);
  const a = douglasPeucker(grid.slice(0, mid + 1), TOLERANCE);
  const b = douglasPeucker([...grid.slice(mid), grid[0] as [number, number]], TOLERANCE);
  const simplified: Ring = [...a.slice(0, -1), ...b.slice(0, -1)];
  const quantized: Ring = [];
  for (const [x, y] of simplified) {
    const q: [number, number] = [Math.round(x), Math.round(y)];
    const prev = quantized[quantized.length - 1];
    if (!prev || prev[0] !== q[0] || prev[1] !== q[1]) quantized.push(q);
  }
  const firstQ = quantized[0];
  const lastQ = quantized[quantized.length - 1];
  if (firstQ && lastQ && quantized.length > 1 && firstQ[0] === lastQ[0] && firstQ[1] === lastQ[1]) quantized.pop();
  if (quantized.length < 3 || ringArea(quantized) < MIN_AREA) return null;
  return quantized;
}

function toPath(rings: Ring[]): string {
  const num = (n: number, prevWasNumber: boolean): string => (n < 0 || !prevWasNumber ? String(n) : ` ${n}`);
  let d = '';
  for (const ring of rings) {
    const [x0, y0] = ring[0] as [number, number];
    d += `M${x0} ${y0}l`;
    let prevX = x0;
    let prevY = y0;
    let first = true;
    for (const [x, y] of ring.slice(1)) {
      d += num(x - prevX, !first);
      d += num(y - prevY, true);
      first = false;
      prevX = x;
      prevY = y;
    }
    d += 'z';
  }
  return d;
}

async function loadGeoJson(): Promise<{ features: { geometry: Geometry }[] }> {
  const arg = process.argv[2];
  if (arg) return JSON.parse(readFileSync(resolve(arg), 'utf8'));
  const res = await fetch(SOURCE_URL);
  if (!res.ok) throw new Error(`téléchargement impossible : HTTP ${res.status}`);
  return (await res.json()) as { features: { geometry: Geometry }[] };
}

async function main(): Promise<void> {
  const geo = await loadGeoJson();
  const rings: Ring[] = [];
  let rawPoints = 0;
  for (const feature of geo.features) {
    const polygons =
      feature.geometry.type === 'Polygon'
        ? [feature.geometry.coordinates as number[][][]]
        : (feature.geometry.coordinates as number[][][][]);
    for (const polygon of polygons) {
      for (const ring of polygon) {
        rawPoints += ring.length;
        const processed = processRing(ring);
        if (processed) rings.push(processed);
      }
    }
  }
  const d = toPath(rings);
  const points = rings.reduce((n, r) => n + r.length, 0);
  const source = `/**
 * Silhouette des continents de la carte du passeport (fichier GÉNÉRÉ, ne pas éditer à la main).
 *
 * Source : Natural Earth, \`ne_110m_land\` (https://www.naturalearthdata.com/), domaine public
 * (« Natural Earth is in the public domain », aucune attribution requise ; crédit affiché dans Réglages
 * par courtoisie). Fichier d'origine :
 * ${SOURCE_URL}
 *
 * Génération : \`node scripts/build-land.ts\` (voir docs/LAND.md) : projection equirectangulaire en
 * demi-degrés, Douglas-Peucker (tolérance ${TOLERANCE} unité), quantification entière, ${rings.length} anneaux et ${points} points
 * (${rawPoints} dans la source). Aucune requête réseau à l'exécution : le chemin est livré dans le bundle.
 */

/** Taille d'une unité du chemin en degrés : le chemin vit dans une grille 720×360. */
export const LAND_UNIT_DEGREES = 0.5;

/** Chemin SVG relatif (grille 720×360, 0,5° par unité). À dessiner avec \`transform="scale(0.5)"\` dans l'espace 360×180. */
export const LAND_PATH =
  '${d}';
`;
  writeFileSync(OUT_PATH, source);
  process.stdout.write(
    `landPath.ts : ${rings.length} anneaux, ${points} points (source ${rawPoints}), ${d.length} octets de chemin\n`,
  );
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
