import type { LayerSpecification, StyleSpecification } from 'maplibre-gl';

export interface GlobePalette {
  land: string;
  ocean: string;
  ice: string;
  boundary: string;
}

export function readGlobePalette(root: Element = document.documentElement): GlobePalette {
  const s = window.getComputedStyle(root);
  const pick = (k: string, fb: string) => s.getPropertyValue(k).trim() || fb;
  return {
    land: pick('--globe-land', '#19202a'),
    ocean: pick('--globe-ocean', '#0e1319'),
    ice: pick('--globe-ice', '#232c38'),
    boundary: pick('--globe-boundary', '#2c3644'),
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

export function applyGlobePalette(map: PaintableMap, palette: GlobePalette): void {
  const props: ReadonlyArray<readonly [string, string, string]> = [
    ['land-bg', 'background-color', palette.land],
    ['water', 'fill-color', palette.ocean],
    ['landcover-ice', 'fill-color', palette.ice],
    ['boundary-country', 'line-color', palette.boundary],
  ];
  for (const [id, prop, val] of props) {
    if (map.getLayer(id)) map.setPaintProperty(id, prop, val);
  }
}
