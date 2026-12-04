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
    const geometry = greatCircle([flight.origin.lon, flight.origin.lat], [end.lon, end.lat]);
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

export interface ShareImageLayout {
  scale: number;
  canvasWidth: number;
  canvasHeight: number;
  /** Zone réellement dessinée et visible (clip) de la carte, en px canvas. */
  mapLeft: number;
  mapTop: number;
  mapWidth: number;
  mapHeight: number;
}

/**
 * Mise en page de l'image de partage : la carte occupe l'intégralité de l'espace 360×180 mis à
 * l'échelle, encadrée d'une marge uniforme — aucune zone de la carte n'est rognée par le clip.
 */
export function shareImageLayout(scale = 3, marginUnits = 8, titleUnits = 52): ShareImageLayout {
  const margin = marginUnits * scale;
  const titleHeight = titleUnits * scale;
  return {
    scale,
    canvasWidth: MAP_WIDTH * scale + 2 * margin,
    canvasHeight: MAP_HEIGHT * scale + titleHeight + margin,
    mapLeft: margin,
    mapTop: titleHeight,
    mapWidth: MAP_WIDTH * scale,
    mapHeight: MAP_HEIGHT * scale,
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
