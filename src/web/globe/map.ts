import 'maplibre-gl/dist/maplibre-gl.css';
import { Map as MapLibreMap, setWorkerUrl } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { fr } from '../../shared/i18n/fr.ts';
import { fetchOpenFreeMapSource, GLOBE_MAX_ZOOM } from './basemap.ts';
import { applyGlobePalette, buildBasemapLayers, buildGlobeStyle, readGlobePalette } from './style.ts';

let workerReady = false;

export interface GlobeCallbacks {
  onReady?: () => void;
  onBasemapUnavailable?: (unavailable: boolean) => void;
  onContextLost?: (lost: boolean) => void;
  onNeedsRecreate?: () => void;
}

export interface GlobeController {
  destroy: () => void;
}

export function mountGlobe(container: HTMLElement, callbacks: GlobeCallbacks): GlobeController {
  if (!workerReady) {
    setWorkerUrl(workerUrl);
    workerReady = true;
  }

  const abort = new AbortController();
  let destroyed = false;
  let basemapAttached = false;
  let contextLost = false;
  let recoveryTimer: ReturnType<typeof setTimeout> | null = null;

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

  const attachBasemap = async (): Promise<void> => {
    if (destroyed || basemapAttached) return;
    if (navigator.onLine === false) {
      callbacks.onBasemapUnavailable?.(true);
      return;
    }
    try {
      const src = await fetchOpenFreeMapSource(abort.signal);
      if (destroyed || basemapAttached) return;
      map.addSource('omt', { type: 'vector', tiles: src.tiles, minzoom: src.minzoom, maxzoom: src.maxzoom });
      for (const layer of buildBasemapLayers(readGlobePalette())) map.addLayer(layer);
      basemapAttached = true;
      callbacks.onBasemapUnavailable?.(false);
    } catch {
      if (!destroyed) callbacks.onBasemapUnavailable?.(true);
    }
  };

  map.on('load', () => {
    if (destroyed) return;
    callbacks.onReady?.();
    void attachBasemap();
  });
  map.on('error', () => {
    if (!destroyed && navigator.onLine === false) callbacks.onBasemapUnavailable?.(true);
  });

  const syncPalette = () => {
    if (!destroyed && map.isStyleLoaded()) applyGlobePalette(map, readGlobePalette());
  };
  const themeObserver = new MutationObserver(syncPalette);
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  const mq = window.matchMedia('(prefers-color-scheme: light)');
  mq.addEventListener('change', syncPalette);

  const onOffline = () => callbacks.onBasemapUnavailable?.(true);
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

  return {
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      abort.abort();
      clearTimer();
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
