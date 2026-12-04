import type { Flight } from './flights.ts';
import { greatCircle } from './geodesic.ts';
import { flightEndPoint, flightRouteKm, flightsForYear, isLocatable } from './passport.ts';

/** Carte annuelle du passeport : projection equirectangulaire pure, espace de dessin 360×180 (x = lon+180, y = 90−lat). Arcs = géodésiques `greatCircle` (antiméridien déjà découpé). Le rendu (SVG écran, Canvas partage) ne fait que mettre à l'échelle. */

export const MAP_WIDTH = 360;
export const MAP_HEIGHT = 180;

export interface MapPoint {
  x: number;
  y: number;
}

export interface YearMapArc {
  id: string;
  flightNumber: string;
  origin: string;
  destination: string;
  /** Segments de la géodésique (plusieurs si elle coupe l'antiméridien). */
  segments: MapPoint[][];
}

export interface YearMapAirport {
  iata: string;
  x: number;
  y: number;
  flights: number;
}

export interface YearMap {
  year: number;
  flightCount: number;
  totalKm: number;
  arcs: YearMapArc[];
  airports: YearMapAirport[];
}

/** Projette un point lon/lat dans l'espace 360 × 180 de la carte. */
export function projectPoint(lon: number, lat: number): MapPoint {
  return { x: lon + 180, y: 90 - lat };
}

/**
 * Primitives de la carte d'une année : un arc par vol effectué et localisé de l'année (les vols dont
 * un aéroport est inconnu de l'index sont ignorés, jamais tracés vers (0,0)), un point par aéroport.
 */
export function buildYearMap(flights: readonly Flight[], year: number): YearMap {
  const arcs: YearMapArc[] = [];
  const airports = new Map<string, YearMapAirport>();
  let totalKm = 0;

  const addAirport = (iata: string, lon: number, lat: number) => {
    const prev = airports.get(iata);
    if (prev) {
      prev.flights += 1;
    } else {
      const { x, y } = projectPoint(lon, lat);
      airports.set(iata, { iata, x, y, flights: 1 });
    }
  };

  for (const flight of flightsForYear(flights, year)) {
    const end = flightEndPoint(flight);
    if (!isLocatable(flight.origin) || !isLocatable(end)) continue;
    totalKm += flightRouteKm(flight);
    // 360×180 equirectangular map (~1 px/°): 16–128 pts stays sub-pixel smooth while keeping 2 000 flights well under 1 s.
    const geometry = greatCircle([flight.origin.lon, flight.origin.lat], [end.lon, end.lat], {
      minPoints: 16,
      maxPoints: 128,
      targetSegmentKm: 120,
    });
    const segments =
      geometry.type === 'LineString'
        ? [geometry.coordinates.map(([lon, lat]) => projectPoint(lon, lat))]
        : geometry.coordinates.map((segment) => segment.map(([lon, lat]) => projectPoint(lon, lat)));
    arcs.push({
      id: flight.id,
      flightNumber: flight.flightNumber,
      origin: flight.origin.iata,
      destination: end.iata,
      segments,
    });
    addAirport(flight.origin.iata, flight.origin.lon, flight.origin.lat);
    addAirport(end.iata, end.lon, end.lat);
  }

  return {
    year,
    flightCount: arcs.length,
    totalKm: Math.round(totalKm * 10) / 10,
    arcs,
    airports: [...airports.values()].sort((a, b) => a.iata.localeCompare(b.iata)),
  };
}

/** Graticule 30° (méridiens et parallèles). */
export function graticuleLines(): MapPoint[][] {
  const lines: MapPoint[][] = [];
  for (let lon = -180; lon <= 180; lon += 30)
    lines.push([
      { x: lon + 180, y: 0 },
      { x: lon + 180, y: MAP_HEIGHT },
    ]);
  for (let lat = -60; lat <= 60; lat += 30)
    lines.push([
      { x: 0, y: 90 - lat },
      { x: MAP_WIDTH, y: 90 - lat },
    ]);
  return lines;
}

/** Une ligne de points → sous-chemin SVG `M x y L x y …` (une décimale). */
function polylineD(points: readonly MapPoint[]): string {
  const r = (n: number) => Math.round(n * 10) / 10;
  return points.map((p, i) => `${i === 0 ? 'M' : 'L'}${r(p.x)} ${r(p.y)}`).join('');
}

/** Graticule en un seul chemin SVG (un nœud DOM au lieu d'une vingtaine). */
export function graticulePath(): string {
  return graticuleLines().map(polylineD).join('');
}

/** Tous les arcs de l'année en un seul chemin SVG : le même `d` sert au halo, au trait (SVG) et à `Path2D` (partage). */
export function arcsPath(map: YearMap): string {
  return map.arcs.flatMap((arc) => arc.segments.map(polylineD)).join('');
}

export interface MapLabel {
  iata: string;
  x: number;
  y: number;
  anchor: 'start' | 'end' | 'middle';
}

export interface LabelOptions {
  /** Corps du texte en unités de carte (360×180). */
  fontSize: number;
  /** Largeur moyenne d'un caractère / corps (police mono ≈ 0,6). */
  charRatio?: number;
  /** Au-delà de ce nombre d'aéroports, aucune étiquette. */
  maxLabels: number;
  /** Rayon du point de l'aéroport. */
  dotRadius: number;
}

/**
 * Étiquettes IATA lisibles : pour chaque aéroport (les plus fréquentés d'abord), on essaie à droite, à
 * gauche, au-dessus puis en dessous du point ; une étiquette qui déborde de la carte ou qui en chevauche
 * une déjà posée est omise. Au-delà de `maxLabels` aéroports, aucune étiquette (carte trop chargée).
 */
export function placeLabels(airports: readonly YearMapAirport[], options: LabelOptions): MapLabel[] {
  if (airports.length === 0 || airports.length > options.maxLabels) return [];
  const { fontSize, dotRadius } = options;
  const charW = fontSize * (options.charRatio ?? 0.6);
  const gap = dotRadius + 1.2;
  const placed: { x0: number; x1: number; y0: number; y1: number }[] = [];
  const dots = airports.map((a) => ({
    x0: a.x - dotRadius,
    x1: a.x + dotRadius,
    y0: a.y - dotRadius,
    y1: a.y + dotRadius,
  }));
  const labels: MapLabel[] = [];
  const order = [...airports].sort((a, b) => b.flights - a.flights || a.iata.localeCompare(b.iata));
  for (const airport of order) {
    const w = airport.iata.length * charW;
    const candidates: {
      anchor: MapLabel['anchor'];
      x: number;
      y: number;
      box: { x0: number; x1: number; y0: number; y1: number };
    }[] = [
      {
        anchor: 'start',
        x: airport.x + gap,
        y: airport.y + fontSize * 0.35,
        box: {
          x0: airport.x + gap,
          x1: airport.x + gap + w,
          y0: airport.y - fontSize / 2,
          y1: airport.y + fontSize / 2,
        },
      },
      {
        anchor: 'end',
        x: airport.x - gap,
        y: airport.y + fontSize * 0.35,
        box: {
          x0: airport.x - gap - w,
          x1: airport.x - gap,
          y0: airport.y - fontSize / 2,
          y1: airport.y + fontSize / 2,
        },
      },
      {
        anchor: 'middle',
        x: airport.x,
        y: airport.y - gap - 0.5,
        box: { x0: airport.x - w / 2, x1: airport.x + w / 2, y0: airport.y - gap - fontSize, y1: airport.y - gap },
      },
      {
        anchor: 'middle',
        x: airport.x,
        y: airport.y + gap + fontSize * 0.8,
        box: { x0: airport.x - w / 2, x1: airport.x + w / 2, y0: airport.y + gap, y1: airport.y + gap + fontSize },
      },
    ];
    const hit = (
      a: { x0: number; x1: number; y0: number; y1: number },
      b: { x0: number; x1: number; y0: number; y1: number },
    ) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
    const found = candidates.find(
      (c) =>
        c.box.x0 >= 0 &&
        c.box.x1 <= MAP_WIDTH &&
        c.box.y0 >= 0 &&
        c.box.y1 <= MAP_HEIGHT &&
        !placed.some((p) => hit(p, c.box)) &&
        !dots.some((d, i) => airports[i] !== airport && hit(d, c.box)),
    );
    if (!found) continue;
    placed.push(found.box);
    labels.push({ iata: airport.iata, x: found.x, y: found.y, anchor: found.anchor });
  }
  return labels.sort((a, b) => a.iata.localeCompare(b.iata));
}

export interface ShareImageLayout {
  scale: number;
  canvasWidth: number;
  canvasHeight: number;
  margin: number;
  /** Zone réellement dessinée et visible (clip) de la carte, en px canvas. */
  mapLeft: number;
  mapTop: number;
  mapWidth: number;
  mapHeight: number;
  /** Blocs sous la carte, en px canvas (haut de chaque bloc). */
  headerTop: number;
  flagsTop: number;
  flagsHeight: number;
  statsTop: number;
  statsRowHeight: number;
  mrzTop: number;
}

/**
 * Mise en page de l'image de partage (portrait, ≈ 1176 × 1320 à l'échelle 3) : en-tête, carte 360×180
 * mise à l'échelle sans rognage, bande de drapeaux, six statistiques sur deux rangées, bande MRZ.
 */
export function shareImageLayout(scale = 3, marginUnits = 16): ShareImageLayout {
  const margin = marginUnits * scale;
  const mapTopUnits = 74;
  const flagsTopUnits = mapTopUnits + MAP_HEIGHT + 14;
  const flagsHeightUnits = 26;
  const statsTopUnits = flagsTopUnits + flagsHeightUnits + 16;
  const statsRowUnits = 38;
  const mrzTopUnits = statsTopUnits + 2 * statsRowUnits + 8;
  const mrzHeightUnits = 30;
  return {
    scale,
    margin,
    canvasWidth: MAP_WIDTH * scale + 2 * margin,
    canvasHeight: (mrzTopUnits + mrzHeightUnits) * scale + margin,
    mapLeft: margin,
    mapTop: mapTopUnits * scale,
    mapWidth: MAP_WIDTH * scale,
    mapHeight: MAP_HEIGHT * scale,
    headerTop: margin,
    flagsTop: flagsTopUnits * scale,
    flagsHeight: flagsHeightUnits * scale,
    statsTop: statsTopUnits * scale,
    statsRowHeight: statsRowUnits * scale,
    mrzTop: mrzTopUnits * scale,
  };
}

/** Coordonnées canvas d'un point de la carte dans l'image de partage. */
export function layoutPoint(layout: ShareImageLayout, p: MapPoint): MapPoint {
  return { x: layout.mapLeft + p.x * layout.scale, y: layout.mapTop + p.y * layout.scale };
}

/** Le point de carte est-il entièrement dans la zone visible de l'image (ni coupé ni hors clip) ? */
export function layoutCoversPoint(layout: ShareImageLayout, p: MapPoint): boolean {
  const { x, y } = layoutPoint(layout, p);
  return (
    x >= layout.mapLeft &&
    x <= layout.mapLeft + layout.mapWidth &&
    y >= layout.mapTop &&
    y <= layout.mapTop + layout.mapHeight
  );
}
