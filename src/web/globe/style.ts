import type { LayerSpecification, StyleSpecification } from 'maplibre-gl';

export interface GlobePalette {
  land: string;
  ocean: string;
  ice: string;
  boundary: string;
  atmosphere: string;
  arcUpcoming: string;
  arcPast: string;
  arcActive: string;
  arcSelected: string;
}

export function readGlobePalette(root: Element = document.documentElement): GlobePalette {
  const s = window.getComputedStyle(root);
  const pick = (k: string, fb: string) => s.getPropertyValue(k).trim() || fb;
  return {
    land: pick('--globe-land', '#4e5d6d'),
    ocean: pick('--globe-ocean', '#172b3a'),
    ice: pick('--globe-ice', '#697a8c'),
    boundary: pick('--globe-boundary', '#7e90a3'),
    atmosphere: pick('--globe-atmosphere', 'rgb(52 192 210 / 0.3)'),
    arcUpcoming: pick('--globe-arc-upcoming', '#34c0d2'),
    arcPast: pick('--globe-arc-past', '#8592a3'),
    arcActive: pick('--globe-arc-active', '#34c0d2'),
    arcSelected: pick('--globe-arc-selected', '#edf1f5'),
  };
}

export function buildGlobeStyle(palette: GlobePalette): StyleSpecification {
  return {
    version: 8,
    projection: { type: 'globe' },
    sky: { 'atmosphere-blend': 0 },
    sources: {},
    layers: [{ id: 'land-bg', type: 'background', paint: { 'background-color': palette.land } }],
  };
}

export function buildBasemapLayers(palette: GlobePalette): LayerSpecification[] {
  return [
    { id: 'water', type: 'fill', source: 'omt', 'source-layer': 'water', paint: { 'fill-color': palette.ocean } },
    {
      id: 'landcover-ice',
      type: 'fill',
      source: 'omt',
      'source-layer': 'landcover',
      filter: ['==', ['get', 'class'], 'ice'],
      paint: { 'fill-color': palette.ice },
    },
    {
      id: 'boundary-country',
      type: 'line',
      source: 'omt',
      'source-layer': 'boundary',
      filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1]],
      paint: { 'line-color': palette.boundary, 'line-width': 0.5 },
    },
  ];
}

export interface PaintableMap {
  getLayer(id: string): unknown;
  setPaintProperty(layerId: string, name: string, value: unknown): unknown;
}

export function arcPastColorExpr(palette: GlobePalette): unknown[] {
  return ['case', ['boolean', ['feature-state', 'selected'], false], palette.arcSelected, palette.arcPast];
}

export function arcUpcomingColorExpr(palette: GlobePalette): unknown[] {
  return [
    'case',
    ['boolean', ['feature-state', 'selected'], false],
    palette.arcSelected,
    ['==', ['get', 'kind'], 'active'],
    palette.arcActive,
    palette.arcUpcoming,
  ];
}

/**
 * Repaints every themed layer in place (theme switch: never `setStyle`).
 * `sphere` is the solid-sphere colour shown while the basemap is unavailable (ocean, so the globe
 * stays readable on the page background in both themes); with tiles it is the land colour.
 */
export function applyGlobePalette(map: PaintableMap, palette: GlobePalette, sphere: string = palette.land): void {
  const props: ReadonlyArray<readonly [string, string, unknown]> = [
    ['land-bg', 'background-color', sphere],
    ['water', 'fill-color', palette.ocean],
    ['landcover-ice', 'fill-color', palette.ice],
    ['boundary-country', 'line-color', palette.boundary],
    ['arcs-past', 'line-color', arcPastColorExpr(palette)],
    ['arcs-upcoming', 'line-color', arcUpcomingColorExpr(palette)],
    ['airports-dots', 'circle-color', ['case', ['get', 'hasUpcoming'], palette.arcUpcoming, palette.arcPast]],
    ['airports-dots', 'circle-stroke-color', palette.land],
  ];
  for (const [id, prop, val] of props) {
    if (map.getLayer(id)) map.setPaintProperty(id, prop, val);
  }
}
