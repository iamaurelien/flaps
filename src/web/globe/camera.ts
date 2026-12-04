import type { Map as MapLibreMap } from 'maplibre-gl';
import type { Flight, FlightList } from '../../shared/flights.ts';
import type { LonLat } from '../../shared/geodesic.ts';
import type { CameraPadding, CameraViewport } from '../../shared/globeCamera.ts';
import { cameraForFlightList, computeGlobeCamera, flightEndpoints, GLOBE_MIN_ZOOM } from '../../shared/globeCamera.ts';
import { prefersReducedMotion } from './support.ts';

export const DEFAULT_GLOBE_PADDING: CameraPadding = { top: 80, right: 24, bottom: 96, left: 24 };

function viewportOf(map: MapLibreMap): CameraViewport {
  const el = map.getContainer();
  return { width: el.clientWidth || 390, height: el.clientHeight || 844 };
}

function uniquePoints(points: readonly LonLat[]): LonLat[] {
  const seen = new Set<string>();
  const out: LonLat[] = [];
  for (const pt of points) {
    const key = `${pt[0]},${pt[1]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(pt);
  }
  return out;
}

function allPointsInside(map: MapLibreMap, points: readonly LonLat[], vp: CameraViewport, pad: CameraPadding): boolean {
  const maxX = vp.width - pad.right;
  const maxY = vp.height - pad.bottom;
  for (const [lon, lat] of points) {
    const p = map.project([lon, lat]);
    if (p.x < pad.left || p.x > maxX || p.y < pad.top || p.y > maxY) return false;
  }
  return true;
}

export interface FitPlan {
  center: LonLat;
  zoom: number;
  maxZoom: number;
  points: LonLat[];
  activePoints: LonLat[];
  viewport: CameraViewport;
  padding: CameraPadding;
}

/** Pure part of the overview camera (reads the container size once): spherical centroid, capped zoom, distinct endpoints. */
export function planFitFlights(
  map: MapLibreMap,
  list: FlightList,
  padding: CameraPadding = DEFAULT_GLOBE_PADDING,
): FitPlan {
  const viewport = viewportOf(map);
  const { target, points, activePoints, maxZoom } = cameraForFlightList(list, viewport, padding);
  // Many flights share a handful of airports: project each distinct point once.
  return {
    center: target.center,
    zoom: target.zoom,
    maxZoom,
    points: uniquePoints(points),
    activePoints: uniquePoints(activePoints),
    viewport,
    padding,
  };
}

/**
 * Applies the overview plan with `jumpTo`.
 *
 * Framing rule:
 * - Never exceeds `plan.maxZoom` (so the planetary limb stays visible).
 * - If the overview was capped at `plan.maxZoom` (clustered flights), trust the spherical framing
 *   and only step down if the active flight's endpoints would fall outside the padded frame.
 * - Otherwise (wide intercontinental spread already below the cap), refine zoom down at most 4×
 *   until projected endpoints fit inside the padded frame.
 */
export function applyFitPlan(map: MapLibreMap, plan: FitPlan): void {
  const { center, points, activePoints, viewport, padding, maxZoom } = plan;
  let zoom = Math.min(plan.zoom, maxZoom);
  map.jumpTo({ center: [center[0], center[1]], zoom, padding });
  if (points.length === 0) return;

  const capped = zoom >= maxZoom - 1e-6;
  const checkedPoints = capped ? activePoints : points;
  if (checkedPoints.length === 0) return;

  for (let i = 0; i < 4; i++) {
    if (allPointsInside(map, checkedPoints, viewport, padding)) break;
    const nextZoom = Math.max(GLOBE_MIN_ZOOM, zoom - 0.25);
    if (nextZoom === zoom) break;
    zoom = nextZoom;
    map.jumpTo({ center: [center[0], center[1]], zoom, padding });
  }
}

/** Focuses a single flight via `flyTo` (or `jumpTo` when prefers-reduced-motion is active). */
export function flyToFlightOnGlobe(
  map: MapLibreMap,
  flight: Flight,
  durationMs = 1500,
  padding: CameraPadding = DEFAULT_GLOBE_PADDING,
): void {
  const vp = viewportOf(map);
  const target = computeGlobeCamera(flightEndpoints(flight), vp, padding);
  if (prefersReducedMotion() || durationMs <= 0) {
    map.jumpTo({ center: [target.center[0], target.center[1]], zoom: target.zoom, padding });
  } else {
    map.flyTo({ center: [target.center[0], target.center[1]], zoom: target.zoom, padding, duration: durationMs });
  }
}
