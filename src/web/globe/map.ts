import 'maplibre-gl/dist/maplibre-gl.css';
import { Map as MapLibreMap, setWorkerUrl } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { buildAirportsFeatureCollection, buildArcsFeatureCollection } from '../../shared/arcs.ts';
import type { Flight, FlightList } from '../../shared/flights.ts';
import { fr } from '../../shared/i18n/fr.ts';
import { createAirportLabels, ensureAirportsLayer, setAirportsData } from './airports.ts';
import { ARCS_HIT_LAYER, ARCS_PAST_LAYER, ensureArcsLayers, setArcsData, setSelectedArc } from './arcs.ts';
import { fetchOpenFreeMapSource, GLOBE_MAX_ZOOM } from './basemap.ts';
import { DEFAULT_GLOBE_PADDING, fitFlightsOnGlobe, flyToFlightOnGlobe } from './camera.ts';
import { applyGlobePalette, buildBasemapLayers, buildGlobeStyle, readGlobePalette } from './style.ts';

let workerReady = false;

export interface GlobeCallbacks {
  onReady?: () => void;
  onBasemapUnavailable?: (unavailable: boolean) => void;
  onContextLost?: (lost: boolean) => void;
  onNeedsRecreate?: () => void;
  onSelectFlight?: (flight: Flight | null) => void;
}

export interface GlobeController {
  setFlights: (list: FlightList) => void;
  selectFlight: (flightId: string | null) => void;
  flyToFlight: (flightIdOrNumber: string, durationMs?: number) => boolean;
  destroy: () => void;
}

export function mountGlobe(container: HTMLElement, callbacks: GlobeCallbacks): GlobeController {
  if (!workerReady) {
    setWorkerUrl(workerUrl);
    workerReady = true;
  }

  const abort = new AbortController();
  let destroyed = false;
  let loaded = false;
  let basemapAttached = false;
  let contextLost = false;
  let recoveryTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingFlights: FlightList | null = null;
  let flightById = new Map<string, Flight>();
  let lastArcsData: ReturnType<typeof buildArcsFeatureCollection> = { type: 'FeatureCollection', features: [] };
  let selectedId: string | null = null;

  const map = new MapLibreMap({
    container,
    style: buildGlobeStyle(readGlobePalette()),
    center: [10, 28],
    zoom: 1.3,
    minZoom: 0.3,
    maxZoom: GLOBE_MAX_ZOOM,
    attributionControl: false,
    dragRotate: false,
    touchPitch: false,
    pitchWithRotate: false,
    pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
    maxTileCacheSize: 24,
    canvasContextAttributes: { antialias: false },
    locale: fr.globe.locale,
    transformRequest: (url: string) => ({ url, credentials: 'same-origin' }),
  });
  map.touchZoomRotate.disableRotation();

  const labels = createAirportLabels(map);

  const selectFlight = (nextId: string | null): void => {
    if (destroyed) return;
    const validId = nextId && flightById.has(nextId) ? nextId : null;
    setSelectedArc(map, selectedId, validId);
    selectedId = validId;
    const flight = validId ? (flightById.get(validId) ?? null) : null;
    labels.setSelectedFlight(flight);
    callbacks.onSelectFlight?.(flight);
  };

  const applyFlights = (list: FlightList): void => {
    flightById = new Map();
    for (const f of [...list.past, ...list.upcoming]) {
      if (f.status !== 'cancelled') flightById.set(f.id, f);
    }
    const palette = readGlobePalette();
    ensureArcsLayers(map, palette);
    ensureAirportsLayer(map, palette);
    lastArcsData = buildArcsFeatureCollection(list);
    setArcsData(map, lastArcsData);
    setAirportsData(map, buildAirportsFeatureCollection(list));
    if (selectedId && !flightById.has(selectedId)) selectFlight(null);
    fitFlightsOnGlobe(map, list, DEFAULT_GLOBE_PADDING);
  };

  const flyToFlight = (flightIdOrNumber: string, durationMs = 1500): boolean => {
    if (destroyed || !loaded) return false;
    const found =
      flightById.get(flightIdOrNumber) ?? [...flightById.values()].find((f) => f.flightNumber === flightIdOrNumber);
    if (!found) return false;
    flyToFlightOnGlobe(map, found, durationMs, DEFAULT_GLOBE_PADDING);
    return true;
  };

  // Without tiles the sphere is a flat disc: paint it as ocean so it stays readable on the page
  // background in both themes (light land on light bg was 1.02:1).
  const setBasemapUnavailable = (unavailable: boolean): void => {
    if (destroyed) return;
    const palette = readGlobePalette();
    basemapAttached = !unavailable;
    applyGlobePalette(map, palette, unavailable ? palette.ocean : palette.land);
    callbacks.onBasemapUnavailable?.(unavailable);
  };

  const attachBasemap = async (): Promise<void> => {
    if (destroyed || basemapAttached) return;
    if (navigator.onLine === false) {
      setBasemapUnavailable(true);
      return;
    }
    try {
      const src = await fetchOpenFreeMapSource(abort.signal);
      if (destroyed || basemapAttached) return;
      map.addSource('omt', { type: 'vector', tiles: src.tiles, minzoom: src.minzoom, maxzoom: src.maxzoom });
      const beforeId = map.getLayer(ARCS_PAST_LAYER) ? ARCS_PAST_LAYER : undefined;
      for (const layer of buildBasemapLayers(readGlobePalette())) map.addLayer(layer, beforeId);
      setBasemapUnavailable(false);
    } catch {
      setBasemapUnavailable(true);
    }
  };

  map.on('load', () => {
    if (destroyed) return;
    loaded = true;
    const palette = readGlobePalette();
    ensureArcsLayers(map, palette);
    ensureAirportsLayer(map, palette);
    if (pendingFlights) {
      applyFlights(pendingFlights);
      pendingFlights = null;
    }
    callbacks.onReady?.();
    void attachBasemap();
  });
  map.on('error', () => {
    if (navigator.onLine === false) setBasemapUnavailable(true);
  });

  map.on('click', ARCS_HIT_LAYER, (e) => {
    const id = e.features?.[0]?.id;
    selectFlight(id != null ? String(id) : null);
  });
  map.on('click', (e) => {
    if (!map.getLayer(ARCS_HIT_LAYER)) return;
    if (map.queryRenderedFeatures(e.point, { layers: [ARCS_HIT_LAYER] }).length === 0) selectFlight(null);
  });

  const syncPalette = () => {
    if (destroyed || !map.isStyleLoaded()) return;
    const palette = readGlobePalette();
    applyGlobePalette(map, palette, basemapAttached ? palette.land : palette.ocean);
  };
  const themeObserver = new MutationObserver(syncPalette);
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  const mq = window.matchMedia('(prefers-color-scheme: light)');
  mq.addEventListener('change', syncPalette);

  const onOffline = () => setBasemapUnavailable(true);
  const onOnline = () => (basemapAttached ? callbacks.onBasemapUnavailable?.(false) : void attachBasemap());
  window.addEventListener('offline', onOffline);
  window.addEventListener('online', onOnline);

  const clearTimer = () => {
    if (recoveryTimer !== null) clearTimeout(recoveryTimer);
    recoveryTimer = null;
  };
  const scheduleRecovery = () => {
    clearTimer();
    if (!contextLost || document.visibilityState !== 'visible') return;
    recoveryTimer = setTimeout(() => !destroyed && contextLost && callbacks.onNeedsRecreate?.(), 3000);
  };
  const canvas = map.getCanvas();
  const onLost = (ev: Event) => {
    ev.preventDefault();
    contextLost = true;
    callbacks.onContextLost?.(true);
    scheduleRecovery();
  };
  const onRestored = () => {
    contextLost = false;
    clearTimer();
    callbacks.onContextLost?.(false);
  };
  const onVis = () => document.visibilityState === 'visible' && contextLost && scheduleRecovery();
  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onRestored);
  document.addEventListener('visibilitychange', onVis);

  const handle = { map, selectFlight, flyToFlight, getArcsData: () => lastArcsData };
  (container as unknown as Record<string, unknown>).__flapsGlobe = handle;

  return {
    setFlights: (list) => {
      if (destroyed) return;
      if (loaded) applyFlights(list);
      else pendingFlights = list;
    },
    selectFlight,
    flyToFlight,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      delete (container as unknown as Record<string, unknown>).__flapsGlobe;
      abort.abort();
      clearTimer();
      labels.clear();
      themeObserver.disconnect();
      mq.removeEventListener('change', syncPalette);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      document.removeEventListener('visibilitychange', onVis);
      map.remove();
    },
  };
}
