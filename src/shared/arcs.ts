import type { AirportRef, Flight, FlightList } from './flights.ts';
import type { ArcGeometry } from './geodesic.ts';
import { greatCircle } from './geodesic.ts';

export type ArcKind = 'past' | 'upcoming' | 'active';

export interface ArcFeatureProperties {
  id: string;
  flightNumber: string;
  kind: ArcKind;
  origin: string;
  destination: string;
}

export interface ArcFeature {
  type: 'Feature';
  id: string;
  geometry: ArcGeometry;
  properties: ArcFeatureProperties;
}

export interface ArcFeatureCollection {
  type: 'FeatureCollection';
  features: ArcFeature[];
}

export interface AirportPointProperties {
  iata: string;
  name: string;
  city: string;
  hasUpcoming: boolean;
}

export interface AirportFeature {
  type: 'Feature';
  id: string;
  geometry: { type: 'Point'; coordinates: readonly [number, number] };
  properties: AirportPointProperties;
}

export interface AirportFeatureCollection {
  type: 'FeatureCollection';
  features: AirportFeature[];
}

function toArcFeature(flight: Flight, kind: ArcKind): ArcFeature {
  const end = flight.divertedTo ?? flight.destination;
  return {
    type: 'Feature',
    id: flight.id,
    geometry: greatCircle([flight.origin.lon, flight.origin.lat], [end.lon, end.lat]),
    properties: {
      id: flight.id,
      flightNumber: flight.flightNumber,
      kind,
      origin: flight.origin.iata,
      destination: end.iata,
    },
  };
}

/** Builds a single GeoJSON FeatureCollection for all non-cancelled flights. */
export function buildArcsFeatureCollection(list: FlightList): ArcFeatureCollection {
  const features: ArcFeature[] = [];
  for (const flight of list.past) {
    if (flight.status === 'cancelled') continue;
    features.push(toArcFeature(flight, 'past'));
  }
  for (const flight of list.upcoming) {
    if (flight.status === 'cancelled') continue;
    features.push(toArcFeature(flight, flight.status === 'active' ? 'active' : 'upcoming'));
  }
  return { type: 'FeatureCollection', features };
}

/** Deduplicated airport Point FeatureCollection for all non-cancelled flights. */
export function buildAirportsFeatureCollection(list: FlightList): AirportFeatureCollection {
  const byIata = new Map<string, { ref: AirportRef; hasUpcoming: boolean }>();
  const add = (ref: AirportRef, hasUpcoming: boolean) => {
    const prev = byIata.get(ref.iata);
    if (prev) {
      if (hasUpcoming) prev.hasUpcoming = true;
    } else {
      byIata.set(ref.iata, { ref, hasUpcoming });
    }
  };
  for (const f of list.past) {
    if (f.status === 'cancelled') continue;
    add(f.origin, false);
    add(f.divertedTo ?? f.destination, false);
  }
  for (const f of list.upcoming) {
    if (f.status === 'cancelled') continue;
    add(f.origin, true);
    add(f.divertedTo ?? f.destination, true);
  }
  const features: AirportFeature[] = [];
  for (const { ref, hasUpcoming } of byIata.values()) {
    features.push({
      type: 'Feature',
      id: ref.iata,
      geometry: { type: 'Point', coordinates: [ref.lon, ref.lat] },
      properties: { iata: ref.iata, name: ref.name, city: ref.city, hasUpcoming },
    });
  }
  return { type: 'FeatureCollection', features };
}
