import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import { Marker } from 'maplibre-gl';
import type { AirportFeatureCollection } from '../../shared/arcs.ts';
import type { AirportRef, Flight } from '../../shared/flights.ts';
import type { GlobePalette } from './style.ts';

export const AIRPORTS_SOURCE_ID = 'airports';
export const AIRPORTS_LAYER_ID = 'airports-dots';

type GeoData = Parameters<GeoJSONSource['setData']>[0];
const EMPTY_FC: AirportFeatureCollection = { type: 'FeatureCollection', features: [] };

export function ensureAirportsLayer(map: MapLibreMap, palette: GlobePalette): void {
  if (!map.getSource(AIRPORTS_SOURCE_ID)) {
    map.addSource(AIRPORTS_SOURCE_ID, {
      type: 'geojson',
      data: EMPTY_FC as unknown as GeoData,
      maxzoom: 0,
      buffer: 16,
    });
  }
  if (!map.getLayer(AIRPORTS_LAYER_ID)) {
    map.addLayer({
      id: AIRPORTS_LAYER_ID,
      type: 'circle',
      source: AIRPORTS_SOURCE_ID,
      paint: {
        'circle-radius': 3.5,
        'circle-color': ['case', ['get', 'hasUpcoming'], palette.arcUpcoming, palette.arcPast],
        'circle-stroke-color': palette.land,
        'circle-stroke-width': 1,
      },
    });
  }
}

export function setAirportsData(map: MapLibreMap, data: AirportFeatureCollection): void {
  const src = map.getSource(AIRPORTS_SOURCE_ID) as GeoJSONSource | undefined;
  src?.setData(data as unknown as GeoData);
}

export interface AirportLabelsController {
  setSelectedFlight: (flight: Flight | null) => void;
  clear: () => void;
}

function makeLabelMarker(map: MapLibreMap, airport: AirportRef): Marker {
  const el = document.createElement('div');
  el.className = 'globe-iata-label';
  el.textContent = airport.iata;
  return new Marker({ element: el, anchor: 'bottom', offset: [0, -6] })
    .setLngLat([airport.lon, airport.lat])
    .addTo(map);
}

/** Displays B612 Mono IATA DOM markers only for the currently selected flight. */
export function createAirportLabels(map: MapLibreMap): AirportLabelsController {
  let markers: Marker[] = [];
  const clear = () => {
    for (const m of markers) m.remove();
    markers = [];
  };
  return {
    setSelectedFlight: (flight) => {
      clear();
      if (!flight) return;
      const end = flight.divertedTo ?? flight.destination;
      markers = [makeLabelMarker(map, flight.origin), makeLabelMarker(map, end)];
    },
    clear,
  };
}
