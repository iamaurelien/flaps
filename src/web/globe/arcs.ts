import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import type { ArcFeatureCollection } from '../../shared/arcs.ts';
import type { GlobePalette } from './style.ts';
import { arcPastColorExpr, arcUpcomingColorExpr } from './style.ts';

export const ARCS_SOURCE_ID = 'arcs';
export const ARCS_PAST_LAYER = 'arcs-past';
export const ARCS_UPCOMING_LAYER = 'arcs-upcoming';
export const ARCS_HIT_LAYER = 'arcs-hit';

type GeoData = Parameters<GeoJSONSource['setData']>[0];
const EMPTY_FC: ArcFeatureCollection = { type: 'FeatureCollection', features: [] };

/**
 * Arc rendering layers (one GeoJSON source, three surface-draped line layers).
 *
 * Note on 3D arc elevation: MapLibre GL JS 6.20 `line` layers do not support a native
 * altitude/z-offset property (unlike Mapbox GL JS `line-z-offset`). Replacing the line layers
 * with a raw WebGL `CustomLayerInterface` would break `feature-state` selection,
 * `queryRenderedFeatures` hit-testing, WebKit `gl.LINE_WIDTH = 1` limits, and visually detach
 * surface-anchored aircraft markers from their arc near the limb. Arcs therefore stay draped on
 * the sphere surface with high-density geodesic sampling (64–256 points, <= 60 km segments).
 */
export function ensureArcsLayers(map: MapLibreMap, palette: GlobePalette): void {
  if (!map.getSource(ARCS_SOURCE_ID)) {
    map.addSource(ARCS_SOURCE_ID, {
      type: 'geojson',
      data: EMPTY_FC as unknown as GeoData,
      promoteId: 'id',
      maxzoom: 0,
      buffer: 16,
      tolerance: 0,
    });
  }
  if (!map.getLayer(ARCS_PAST_LAYER)) {
    map.addLayer({
      id: ARCS_PAST_LAYER,
      type: 'line',
      source: ARCS_SOURCE_ID,
      filter: ['==', ['get', 'kind'], 'past'],
      layout: { 'line-cap': 'round' },
      paint: {
        'line-color': arcPastColorExpr(palette) as never,
        'line-width': ['case', ['boolean', ['feature-state', 'selected'], false], 2.5, 1.5],
        'line-opacity': ['case', ['boolean', ['feature-state', 'selected'], false], 1, 0.6],
      },
    });
  }
  if (!map.getLayer(ARCS_UPCOMING_LAYER)) {
    map.addLayer({
      id: ARCS_UPCOMING_LAYER,
      type: 'line',
      source: ARCS_SOURCE_ID,
      filter: ['in', ['get', 'kind'], ['literal', ['upcoming', 'active']]],
      layout: { 'line-cap': 'round' },
      paint: {
        'line-color': arcUpcomingColorExpr(palette) as never,
        'line-width': [
          'case',
          ['boolean', ['feature-state', 'selected'], false],
          3,
          ['==', ['get', 'kind'], 'active'],
          2.5,
          2,
        ],
        'line-opacity': 1,
      },
    });
  }
  if (!map.getLayer(ARCS_HIT_LAYER)) {
    map.addLayer({
      id: ARCS_HIT_LAYER,
      type: 'line',
      source: ARCS_SOURCE_ID,
      paint: { 'line-color': '#000000', 'line-width': 16, 'line-opacity': 0 },
    });
  }
}

export function setArcsData(map: MapLibreMap, data: ArcFeatureCollection): void {
  const src = map.getSource(ARCS_SOURCE_ID) as GeoJSONSource | undefined;
  src?.setData(data as unknown as GeoData);
}

export function setSelectedArc(map: MapLibreMap, prevId: string | null, nextId: string | null): void {
  if (!map.getSource(ARCS_SOURCE_ID)) return;
  if (prevId && prevId !== nextId) {
    map.setFeatureState({ source: ARCS_SOURCE_ID, id: prevId }, { selected: false });
  }
  if (nextId) {
    map.setFeatureState({ source: ARCS_SOURCE_ID, id: nextId }, { selected: true });
  }
}
