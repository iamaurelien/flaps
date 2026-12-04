import type { Flight } from './flights.ts';
import { greatCircle } from './geodesic.ts';
import { flightEndPoint, flightRouteKm, flightsForYear } from './passport.ts';

/**
 * Carte annuelle du passeport, projection equirectangulaire pure (sans dépendance cartographique) :
 * l'espace de dessin fait 360 × 180 unités, x = lon + 180, y = 90 − lat. Les arcs sont les
 * géodésiques existantes (`greatCircle`), déjà découpées à l'antiméridien. Le rendu (SVG dans
 * l'écran, Canvas pour l'image de partage) ne fait que mettre à l'échelle ces primitives.
 */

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
 * Primitives de la carte d'une année : un arc par vol non annulé (origine → arrivée ou
 * déroutement) et un point par aéroport desservi, avec son nombre de vols.
 */
export function buildYearMap(flights: readonly Flight[], year: number): YearMap {
  const yearFlights = flightsForYear(flights, year);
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

  for (const flight of yearFlights) {
    const end = flightEndPoint(flight);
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
    flightCount: yearFlights.length,
    totalKm: Math.round(totalKm * 10) / 10,
    arcs,
    airports: [...airports.values()].sort((a, b) => a.iata.localeCompare(b.iata)),
  };
}

/** Graticule 30° (lignes tous les 30°, équateur et méridien 0 en plus marqués par le rendu). */
export function graticuleLines(): MapPoint[][] {
  const lines: MapPoint[][] = [];
  for (let lon = -180; lon <= 180; lon += 30) {
    lines.push([
      { x: lon + 180, y: 0 },
      { x: lon + 180, y: MAP_HEIGHT },
    ]);
  }
  for (let lat = -60; lat <= 60; lat += 30) {
    lines.push([
      { x: 0, y: 90 - lat },
      { x: MAP_WIDTH, y: 90 - lat },
    ]);
  }
  return lines;
}
