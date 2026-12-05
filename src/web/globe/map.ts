import 'maplibre-gl/dist/maplibre-gl.css';
import { Map as MapLibreMap, setWorkerUrl } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import type { ArcFeature } from '../../shared/arcs.ts';
import { buildAirportsFeatureCollection, listArcSources, toArcFeature } from '../../shared/arcs.ts';
import type { Flight, FlightList } from '../../shared/flights.ts';
import { getActiveMessages } from '../locale.ts';
import { createAirportLabels, ensureAirportsLayer, setAirportsData } from './airports.ts';
import { ARCS_HIT_LAYER, ARCS_PAST_LAYER, ensureArcsLayers, setArcsData, setSelectedArc } from './arcs.ts';
import { createGlobeAtmosphere } from './atmosphere.ts';
import { fetchOpenFreeMapSource, GLOBE_MAX_ZOOM } from './basemap.ts';
import { applyFitPlan, flyToFlightOnGlobe, planFitFlights } from './camera.ts';
import type { BuiltArcMesh } from './elevatedArcs.ts';
import { createElevatedArcsController, createElevatedArcsMeshBuilder, ELEVATED_ARCS_LAYER_ID } from './elevatedArcs.ts';
import { createPlaneController } from './plane.ts';
import { applyGlobePalette, buildBasemapLayers, buildGlobeStyle, readGlobePalette } from './style.ts';

let workerReady = false;

export interface GlobeCallbacks {
  onReady?: () => void;
  onBasemapUnavailable?: (unavailable: boolean) => void;
  onContextLost?: (lost: boolean) => void;
  onNeedsRecreate?: () => void;
  onSelectFlight?: (flight: Flight | null) => void;
}

export interface GlobeMountOptions {
  /** Render 3D elevated geodesic ribbons above the sphere surface (default true; disableable). */
  elevatedArcs?: boolean;
}

export interface GlobeController {
  /** `refit: false` keeps the camera where the user left it (background refresh of live positions). */
  setFlights: (list: FlightList, options?: { refit?: boolean }) => void;
  selectFlight: (flightId: string | null) => void;
  flyToFlight: (flightIdOrNumber: string, durationMs?: number) => boolean;
  recenter: () => void;
  destroy: () => void;
}

/** User-timing entry for the synchronous main-thread cost of our own globe code (read by the perf harness). */
const SLICE_MS = 8;

function yieldToMain(): Promise<void> {
  const sched = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  return sched?.yield ? sched.yield() : new Promise((resolve) => setTimeout(resolve, 0));
}

function measure(name: string, start: number): void {
  performance.measure(name, { start, end: performance.now() });
}

export function mountGlobe(
  container: HTMLElement,
  callbacks: GlobeCallbacks,
  options: GlobeMountOptions = {},
): GlobeController {
  const useElevatedArcs = options.elevatedArcs ?? true;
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
  let lastList: FlightList | null = null;
  /** Sticky until a fit is applied: a refresh without refit must not cancel the one still due. */
  let refitDue = false;
  let flightById = new Map<string, Flight>();
  let lastArcsData: { type: 'FeatureCollection'; features: ArcFeature[] } = { type: 'FeatureCollection', features: [] };
  let lastElevatedMesh: BuiltArcMesh | null = null;
  let applyGen = 0;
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
    locale: getActiveMessages().globe.locale,
    transformRequest: (url: string) => ({ url, credentials: 'same-origin' }),
  });
  map.touchZoomRotate.disableRotation();
  // Shift+←/→ would rotate the map by ±15°: the bearing stays at 0 like drag and touch.
  map.keyboard.disableRotation();

  const labels = createAirportLabels(map);
  const planes = createPlaneController(map, (id) => selectFlight(id));
  const atmosphere = createGlobeAtmosphere(map, container);
  const elevatedArcs = useElevatedArcs ? createElevatedArcsController(readGlobePalette()) : null;

  const ensureElevatedLayer = () => {
    if (elevatedArcs && !map.getLayer(ELEVATED_ARCS_LAYER_ID)) {
      map.addLayer(elevatedArcs.layer);
    }
  };

  const selectFlight = (nextId: string | null): void => {
    if (destroyed) return;
    const t0 = performance.now();
    const validId = nextId && flightById.has(nextId) ? nextId : null;
    setSelectedArc(map, selectedId, validId);
    elevatedArcs?.setSelectedId(validId);
    selectedId = validId;
    const flight = validId ? (flightById.get(validId) ?? null) : null;
    labels.setSelectedFlight(flight);
    callbacks.onSelectFlight?.(flight);
    measure('flaps:arcs-select', t0);
  };

  // Applying many flights is split into slices of at most SLICE_MS of synchronous work, yielding to the
  // main thread in between, so 200 arcs never produce a long task (each slice is a `flaps:arcs-apply` entry).
  const applyFlights = async (list: FlightList): Promise<void> => {
    const gen = ++applyGen;
    let sliceStart = performance.now();
    const endSlice = (): void => measure('flaps:arcs-apply', sliceStart);
    const next = async (): Promise<boolean> => {
      endSlice();
      await yieldToMain();
      sliceStart = performance.now();
      return !destroyed && gen === applyGen;
    };

    const sources = listArcSources(list);
    flightById = new Map(sources.map(({ flight }) => [flight.id, flight]));
    const palette = readGlobePalette();
    ensureArcsLayers(map, palette, useElevatedArcs);
    ensureAirportsLayer(map, palette);
    ensureElevatedLayer();
    if (selectedId && !flightById.has(selectedId)) selectFlight(null);
    planes.setFlights(list);

    const features: ArcFeature[] = [];
    for (const source of sources) {
      features.push(toArcFeature(source));
      if (performance.now() - sliceStart > SLICE_MS && !(await next())) return;
    }
    lastArcsData = { type: 'FeatureCollection', features };
    if (!(await next())) return;
    setArcsData(map, lastArcsData);
    setAirportsData(map, buildAirportsFeatureCollection(list));
    if (elevatedArcs) {
      if (!(await next())) return;
      const builder = createElevatedArcsMeshBuilder(lastArcsData);
      if (performance.now() - sliceStart > SLICE_MS && !(await next())) return;
      for (let i = 0; i < builder.count; i++) {
        builder.appendArc(i);
        if (performance.now() - sliceStart > SLICE_MS && !(await next())) return;
      }
      if (!(await next())) return;
      lastElevatedMesh = builder.finish();
      elevatedArcs.setMesh(lastElevatedMesh);
    }
    if (!refitDue) return endSlice();
    if (!(await next())) return;
    const plan = planFitFlights(map, list);
    if (!(await next())) return;
    applyFitPlan(map, plan);
    refitDue = false;
    endSlice();
  };

  const flyToFlight = (flightIdOrNumber: string, durationMs = 1500): boolean => {
    if (destroyed || !loaded) return false;
    const found =
      flightById.get(flightIdOrNumber) ?? [...flightById.values()].find((f) => f.flightNumber === flightIdOrNumber);
    if (!found) return false;
    flyToFlightOnGlobe(map, found, durationMs);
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
    ensureArcsLayers(map, palette, useElevatedArcs);
    ensureAirportsLayer(map, palette);
    ensureElevatedLayer();
    if (pendingFlights) {
      void applyFlights(pendingFlights);
      pendingFlights = null;
    }
    callbacks.onReady?.();
    void attachBasemap();
  });
  map.on('error', () => {
    if (navigator.onLine === false) setBasemapUnavailable(true);
  });

  map.on('click', (e) => {
    const elevatedHit = elevatedArcs?.hitTest(e.point) ?? null;
    if (elevatedHit) {
      selectFlight(elevatedHit);
      return;
    }
    if (!map.getLayer(ARCS_HIT_LAYER)) {
      selectFlight(null);
      return;
    }
    const groundId = map.queryRenderedFeatures(e.point, { layers: [ARCS_HIT_LAYER] })[0]?.id;
    selectFlight(groundId != null ? String(groundId) : null);
  });

  const syncPalette = () => {
    if (destroyed || !loaded) return;
    const palette = readGlobePalette();
    applyGlobePalette(map, palette, basemapAttached ? palette.land : palette.ocean);
    elevatedArcs?.setPalette(palette);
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
  // MapLibre excludes custom layers from its context-loss style snapshot (`_restoreStyleSnapshot`).
  // Re-attach `flight-arcs-3d` and re-upload the cached mesh once the restored style finishes loading.
  const restoreElevatedLayer = () => {
    if (destroyed || !elevatedArcs) return;
    const reattach = () => {
      if (destroyed || !elevatedArcs) return;
      ensureElevatedLayer();
      if (lastElevatedMesh) {
        elevatedArcs.setMesh(lastElevatedMesh);
      } else if (lastArcsData.features.length > 0) {
        elevatedArcs.setData(lastArcsData);
      }
      elevatedArcs.setSelectedId(selectedId);
      elevatedArcs.setPalette(readGlobePalette());
    };
    if (map.isStyleLoaded()) reattach();
    else map.once('style.load', reattach);
  };
  map.on('webglcontextrestored', restoreElevatedLayer);

  const onRestored = () => {
    contextLost = false;
    clearTimer();
    callbacks.onContextLost?.(false);
  };
  const onVis = () => document.visibilityState === 'visible' && contextLost && scheduleRecovery();
  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onRestored);
  document.addEventListener('visibilitychange', onVis);

  const handle = {
    map,
    selectFlight,
    flyToFlight,
    getArcsData: () => lastArcsData,
    getPlanes: planes.getPlanes,
    getElevatedVertexCount: () => elevatedArcs?.getVertexCount() ?? 0,
    projectElevatedArcPoint: (flightId: string, fraction = 0.5) =>
      elevatedArcs?.projectArcPoint(flightId, fraction) ?? null,
  };
  (container as unknown as Record<string, unknown>).__flapsGlobe = handle;

  const recenter = (): void => {
    if (destroyed || !loaded) return;
    const plan = planFitFlights(map, lastList ?? { upcoming: [], past: [] });
    applyFitPlan(map, plan);
  };

  return {
    setFlights: (list, options) => {
      if (destroyed) return;
      lastList = list;
      refitDue ||= options?.refit ?? true;
      if (loaded) void applyFlights(list);
      else pendingFlights = list;
    },
    selectFlight,
    flyToFlight,
    recenter,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      delete (container as unknown as Record<string, unknown>).__flapsGlobe;
      abort.abort();
      clearTimer();
      labels.clear();
      planes.destroy();
      atmosphere.destroy();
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
