import type { Map as MapLibreMap } from 'maplibre-gl';
import { Marker } from 'maplibre-gl';
import { computeFlightProgress, type FlightProgress, withLivePosition } from '../../shared/flightProgress.ts';
import type { Flight, FlightList } from '../../shared/flights.ts';
import { getActiveMessages } from '../locale.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const REFRESH_MS = 30_000;
/** Latitude step (degrees) used to find where north points on screen. */
const NORTH_PROBE_DEG = 0.5;
/** Below this change (degrees) the icon is not touched: no style write, no style recalc. */
const NORTH_EPSILON_DEG = 0.25;

export interface PlaneSnapshot {
  flightId: string;
  /** Rotation handed to the MapLibre marker: the compass heading of the flight. */
  rotation: number;
  /** Extra screen rotation that makes the heading true on the globe (meridians converge). */
  northCorrection: number;
  progress: FlightProgress;
}

export interface PlaneController {
  setFlights: (list: FlightList) => void;
  getPlanes: () => PlaneSnapshot[];
  destroy: () => void;
}

interface PlaneEntry {
  progress: FlightProgress;
  /** Whether the marker shows a provider position (labelled "en direct") rather than the estimate. */
  live: boolean;
  marker: Marker;
  icon: SVGSVGElement;
  correction: number;
}

function buildIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 32 32');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'globe-plane-icon');
  const path = document.createElementNS(SVG_NS, 'path');
  // Nose up (north), swept wings, tail fins.
  path.setAttribute(
    'd',
    'M16 2.5l2.4 9.2 10.1 6.1v3.4l-10.1-2.6-.9 6.4 3.2 2.5v2.4L16 28.6l-4.7 1v-2.4l3.2-2.5-.9-6.4-10.1 2.6v-3.4l10.1-6.1L16 2.5z',
  );
  svg.append(path);
  return svg;
}

/**
 * Meridian convergence at a point: angle (degrees clockwise) between geographic north on screen and the
 * map's own north. `map.project` already includes `-bearing`, and the `rotationAlignment: 'map'` marker
 * subtracts the bearing again, so the bearing is added back here: only the globe curvature remains.
 */
export function screenNorthAngle(map: MapLibreMap, lon: number, lat: number): number {
  const dir = lat + NORTH_PROBE_DEG > 89 ? -1 : 1;
  const a = map.project([lon, lat]);
  const b = map.project([lon, lat + dir * NORTH_PROBE_DEG]);
  const dx = (b.x - a.x) * dir;
  const dy = (b.y - a.y) * dir;
  if (dx === 0 && dy === 0) return 0;
  return (Math.atan2(dx, -dy) * 180) / Math.PI + map.getBearing();
}

/** Estimated progress, replaced by the provider's position while it is fresh. */
const progressOf = (flight: Flight, nowMs: number) =>
  withLivePosition(flight, computeFlightProgress(flight, nowMs), nowMs);

/**
 * DOM marker for each airborne flight, placed at its live position when the provider has a fresh one,
 * otherwise at its position estimated from the schedule.
 * The marker is a real `<button>`: keyboard reachable, and it opens the flight sheet.
 */
export function createPlaneController(
  map: MapLibreMap,
  onActivate: (flightId: string) => void,
  now: () => number = Date.now,
): PlaneController {
  const planes = new Map<string, PlaneEntry>();
  let list: FlightList | null = null;

  // North correction only depends on the camera. It is recomputed inside MapLibre's own `move` event (already
  // once per rendered frame: no extra requestAnimationFrame, which would add a callback to every frame), written
  // only when it changes visibly, and the listener exists only while a plane is shown.
  let listening = false;
  const syncCorrection = () => {
    for (const plane of planes.values()) {
      const [lon, lat] = plane.progress.position;
      const next = screenNorthAngle(map, lon, lat);
      if (Math.abs(next - plane.correction) < NORTH_EPSILON_DEG && plane.icon.style.length > 0) continue;
      plane.correction = next;
      plane.icon.style.setProperty('--north-correction', `${next.toFixed(1)}deg`);
    }
  };
  const setListening = (on: boolean) => {
    if (on === listening) return;
    listening = on;
    if (on) map.on('move', syncCorrection);
    else map.off('move', syncCorrection);
  };
  // Progress ticker: exists only while the list has an active flight (status `active`), one refresh every
  // 30 s, skipped while the tab is hidden. It never triggers a map render by itself (a marker update is DOM only).
  let timer: number | undefined;
  const setTicking = (on: boolean) => {
    if (on === (timer !== undefined)) return;
    if (on) {
      timer = window.setInterval(onVisible, REFRESH_MS);
      document.addEventListener('visibilitychange', onVisible);
    } else {
      window.clearInterval(timer);
      timer = undefined;
      document.removeEventListener('visibilitychange', onVisible);
    }
  };

  const refresh = () => {
    if (!list) return;
    const nowMs = now();
    const live = new Map<string, { flight: Flight; progress: FlightProgress; isLive: boolean }>();
    for (const flight of list.upcoming) {
      if (flight.status !== 'active') continue;
      const progress = progressOf(flight, nowMs);
      if (progress.phase === 'airborne') live.set(flight.id, { flight, progress, isLive: progress.live !== null });
    }
    for (const [id, plane] of planes) {
      if (live.has(id)) continue;
      plane.marker.remove();
      planes.delete(id);
    }
    for (const [id, { flight, progress, isLive }] of live) {
      let plane = planes.get(id);
      if (!plane) {
        const el = document.createElement('button');
        el.type = 'button';
        el.className = 'globe-plane';
        el.setAttribute('aria-label', getActiveMessages().globe.planeLabel(flight.flightNumber, isLive));
        el.dataset.flightId = id;
        const icon = buildIcon();
        el.append(icon);
        el.addEventListener('click', (ev) => {
          ev.stopPropagation();
          onActivate(id);
        });
        const marker = new Marker({ element: el, rotationAlignment: 'map', pitchAlignment: 'viewport' })
          .setLngLat(progress.position as [number, number])
          .addTo(map);
        plane = { progress, live: isLive, marker, icon, correction: 0 };
        planes.set(id, plane);
      }
      plane.progress = progress;
      if (plane.live !== isLive) {
        plane.live = isLive;
        plane.marker
          .getElement()
          .setAttribute('aria-label', getActiveMessages().globe.planeLabel(flight.flightNumber, isLive));
      }
      // Position and heading change by a fraction of a degree per 30 s tick: skip no-op marker updates.
      const [lon, lat] = progress.position;
      const at = plane.marker.getLngLat();
      if (Math.abs(at.lng - lon) > 1e-4 || Math.abs(at.lat - lat) > 1e-4) plane.marker.setLngLat([lon, lat]);
      if (Math.abs(plane.marker.getRotation() - progress.headingDeg) > 0.05)
        plane.marker.setRotation(progress.headingDeg);
    }
    setListening(planes.size > 0);
    // Tick while an `active` flight has not landed yet (estimated or live), so a plane appears at take-off and disappears at
    // landing; no ticker once every active flight is past its arrival.
    setTicking(list.upcoming.some((f) => f.status === 'active' && progressOf(f, nowMs).phase !== 'after'));
    syncCorrection();
  };

  // Progress is recomputed by the ticker and when the tab becomes visible again, never per frame.
  function onVisible(): void {
    if (!document.hidden && timer !== undefined) refresh();
  }

  return {
    setFlights: (next) => {
      list = next;
      refresh();
    },
    getPlanes: () =>
      [...planes.entries()].map(([flightId, p]) => ({
        flightId,
        rotation: p.marker.getRotation(),
        northCorrection: p.correction,
        progress: p.progress,
      })),
    destroy: () => {
      setListening(false);
      setTicking(false);
      for (const plane of planes.values()) plane.marker.remove();
      planes.clear();
    },
  };
}
