import type { Map as MapLibreMap } from 'maplibre-gl';
import { globeScreenRadiusPx } from '../../shared/globeCamera.ts';

const BASE_RADIUS_PX = 250;
const HALO_RADIUS_FACTOR = 1.24;

export interface GlobeAtmosphereController {
  sync: () => void;
  destroy: () => void;
}

/**
 * Pure opacity fade for the planetary halo & limb shading as the user zooms into a flat local view.
 * Full strength (1) at planetary overview zoom; fades smoothly to 0 once the sphere radius
 * exceeds 1.2× the viewport's longest side (limb far off-screen).
 */
export function atmosphereOpacityForRadius(radiusPx: number, viewportMaxDim: number): number {
  const ratio = radiusPx / Math.max(1, viewportMaxDim);
  if (ratio <= 0.75) return 1;
  if (ratio >= 1.2) return 0;
  return Number((1 - (ratio - 0.75) / 0.45).toFixed(3));
}

/**
 * Mounts two lightweight, pointer-events-none composited layers synced to MapLibre's exact
 * projected globe silhouette (transform + opacity only, zero layout reads during `move`):
 * - `.globe-halo` behind the WebGL canvas: soft atmospheric limb glow
 * - `.globe-shading` over the WebGL canvas (under DOM markers): subtle 3D limb darkening & fresnel edge
 */
export function createGlobeAtmosphere(map: MapLibreMap, container: HTMLElement): GlobeAtmosphereController {
  const halo = document.createElement('div');
  halo.className = 'globe-halo';
  halo.setAttribute('aria-hidden', 'true');

  const shading = document.createElement('div');
  shading.className = 'globe-shading';
  shading.setAttribute('aria-hidden', 'true');

  const canvasContainer = container.querySelector('.maplibregl-canvas-container');
  container.insertBefore(halo, container.firstChild);
  const canvas = map.getCanvas();
  if (canvasContainer && canvas.parentElement === canvasContainer) {
    canvas.insertAdjacentElement('afterend', shading);
  } else {
    container.appendChild(shading);
  }

  let width = container.clientWidth || 390;
  let height = container.clientHeight || 844;
  let lastKey = '';

  const readSize = () => {
    width = container.clientWidth || width;
    height = container.clientHeight || height;
  };

  const sync = () => {
    const zoom = map.getZoom();
    const lat = map.getCenter().lat;
    const pad = map.getPadding();
    const cx = width / 2 + ((pad.left ?? 0) - (pad.right ?? 0)) / 2;
    const cy = height / 2 + ((pad.top ?? 0) - (pad.bottom ?? 0)) / 2;
    const r = globeScreenRadiusPx(zoom, lat, height);
    const opacity = atmosphereOpacityForRadius(r, Math.max(width, height));
    const key = `${cx.toFixed(1)}:${cy.toFixed(1)}:${r.toFixed(1)}:${opacity}`;
    if (key === lastKey) return;
    lastKey = key;

    const shadeScale = r / BASE_RADIUS_PX;
    const haloScale = (r * HALO_RADIUS_FACTOR) / BASE_RADIUS_PX;
    const opStr = String(opacity);
    halo.style.transform = `translate3d(${cx.toFixed(1)}px, ${cy.toFixed(1)}px, 0) scale(${haloScale.toFixed(4)})`;
    halo.style.opacity = opStr;
    shading.style.transform = `translate3d(${cx.toFixed(1)}px, ${cy.toFixed(1)}px, 0) scale(${shadeScale.toFixed(4)})`;
    shading.style.opacity = opStr;
  };

  const onResize = () => {
    readSize();
    lastKey = '';
    sync();
  };

  map.on('move', sync);
  map.on('resize', onResize);
  sync();

  return {
    sync,
    destroy: () => {
      map.off('move', sync);
      map.off('resize', onResize);
      halo.remove();
      shading.remove();
    },
  };
}
