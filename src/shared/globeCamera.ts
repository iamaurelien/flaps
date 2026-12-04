import type { Flight, FlightList } from './flights.ts';
import type { LonLat } from './geodesic.ts';
import { cross, dot, fromUnitVec, norm, toUnitVec } from './geodesic.ts';

export interface CameraViewport {
  width: number;
  height: number;
}

export interface CameraPadding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface GlobeCameraTarget {
  center: LonLat;
  zoom: number;
}

export const GLOBE_MIN_ZOOM = 0.3;
export const GLOBE_MAX_ZOOM = 6;
/**
 * Upper bound for initial overview zoom across screen sizes (~2.2 on 390×844 mobile, ~2.8 on
 * 1280×800 desktop at the equator, adjusted by latitude via `computeOverviewMaxZoom`) so the
 * globe always reads as a planet with a visible limb and atmosphere rather than a flat map.
 */
export const GLOBE_OVERVIEW_MAX_ZOOM = 2.8;
/**
 * Maximum globe pixel radius relative to the viewport's longest side in overview mode.
 * 0.44 leaves ~120 px of limb/atmosphere clearance on 390×844 and ~190 px on 1280×800.
 */
const OVERVIEW_MAX_RADIUS_RATIO = 0.44;
/**
 * Target sphere diameter in overview, relative to the shorter viewport side (~93 %: 363 px of 390 px
 * on mobile), leaving a thin strip for the atmosphere halo.
 */
export const OVERVIEW_TARGET_DIAMETER_RATIO = 0.93;
/** Overview endpoints must stay within this fraction of the screen sphere radius (off the grazing limb). */
const OVERVIEW_LIMB_CLEARANCE = 0.92;
/** Extra px kept between an endpoint and the padded frame edge in the overview fit. */
const OVERVIEW_EDGE_MARGIN_PX = 4;
/** Zoom step of the overview fit scan (~0.7 % of the sphere radius). */
const ZOOM_SCAN_STEP = 0.01;
/**
 * Latitude (°) the recentered overview never exceeds: the farther poleward the camera sits, the flatter
 * high-latitude great-circle arcs look (CDG–JFK bows ~4 px at 36° and ~1.8 px at 43°).
 */
const RECENTER_MAX_LAT_DEG = 36;
/** Longitude/latitude offsets (°) tried around the enclosing cap center when recentering the overview. */
const RECENTER_OFFSETS_DEG = [0, -4, 4, -8, 8, -12, 12] as const;
/** MapLibre's default vertical FOV is 2 * atan(1/3) ≈ 36.87°, so cameraToCenterDistance = 1.5 * height. */
const MAPLIBRE_FOCAL_RATIO = 1.5;
const MAX_VALID_LATITUDE = 85.051129;
/** Minimum cos(angle) between overview center and active flight midpoint (~75°) to keep the active arc on the front hemisphere. */
const ACTIVE_FRONT_COS_MIN = Math.cos((75 * Math.PI) / 180);
const DEFAULT_CAMERA: GlobeCameraTarget = { center: [10, 28], zoom: 1.3 };
const RAD = Math.PI / 180;

export interface GlobeCameraOptions {
  /** Cap zoom via `computeOverviewMaxZoom` so the curved planetary limb stays visible. */
  overview?: boolean;
}

/**
 * Projected screen radius (CSS px) of MapLibre's globe silhouette at pitch 0.
 * Matches MapLibre's vertical perspective projection: rWorld = (512 * 2^z) / (2π cos φ),
 * camera distance f = 1.5 * viewportHeight, rScreen = f * rWorld / sqrt(f^2 + 2 f rWorld).
 */
export function globeScreenRadiusPx(zoom: number, latDeg: number, viewportHeight: number): number {
  const f = Math.max(1, viewportHeight) * MAPLIBRE_FOCAL_RATIO;
  const clampedLat = Math.min(Math.abs(latDeg), MAX_VALID_LATITUDE);
  const cosLat = Math.max(Math.cos(clampedLat * RAD), 0.08);
  const rWorld = (512 * 2 ** zoom) / (2 * Math.PI * cosLat);
  return (f * rWorld) / Math.sqrt(f * f + 2 * f * rWorld);
}

/** World radius (px) of MapLibre's globe at a zoom and center latitude (zoom is Mercator-scaled, hence 1 / cos φ). */
function globeWorldRadiusPx(zoom: number, latDeg: number): number {
  const clampedLat = Math.min(Math.abs(latDeg), MAX_VALID_LATITUDE);
  const cosLat = Math.max(Math.cos(clampedLat * RAD), 0.08);
  return (512 * 2 ** zoom) / (2 * Math.PI * cosLat);
}

/** Inverse of `globeScreenRadiusPx`: zoom at which the globe silhouette has the given screen radius (CSS px). */
export function globeZoomForScreenRadius(radiusPx: number, latDeg: number, viewportHeight: number): number {
  const f = Math.max(1, viewportHeight) * MAPLIBRE_FOCAL_RATIO;
  const r = Math.max(1, radiusPx);
  const rWorld = (r * r) / f + r * Math.sqrt(1 + (r * r) / (f * f));
  const clampedLat = Math.min(Math.abs(latDeg), MAX_VALID_LATITUDE);
  const cosLat = Math.max(Math.cos(clampedLat * RAD), 0.08);
  return Math.log2((2 * Math.PI * rWorld * cosLat) / 512);
}

/**
 * Screen offset (px, x right / y down) of a surface point from the projected camera center, for
 * MapLibre's globe at pitch 0 and bearing 0, plus the depth term needed for a visibility test.
 * The camera sits `f` px above the center on the sphere normal: x = f R e / (R + f - R u).
 */
export function projectGlobeOffset(
  centerVec: readonly [number, number, number],
  pointVec: readonly [number, number, number],
  zoom: number,
  centerLatDeg: number,
  viewportHeight: number,
): { x: number; y: number; visible: boolean; radial: number; silhouette: number } {
  const f = Math.max(1, viewportHeight) * MAPLIBRE_FOCAL_RATIO;
  const R = globeWorldRadiusPx(zoom, centerLatDeg);
  const silhouette = (f * R) / Math.sqrt(f * f + 2 * f * R);
  const east = cross([0, 0, 1], centerVec);
  const eastNorm = norm(east);
  const eastUnit: readonly [number, number, number] =
    eastNorm > 1e-9 ? [east[0] / eastNorm, east[1] / eastNorm, east[2] / eastNorm] : [1, 0, 0];
  const north = cross(centerVec, eastUnit);
  const u = dot(centerVec, pointVec);
  const depth = R + f - R * u;
  const x = (f * R * dot(eastUnit, pointVec)) / depth;
  const y = (-f * R * dot(north, pointVec)) / depth;
  return { x, y, visible: u > R / (R + f), radial: Math.hypot(x, y), silhouette };
}

/**
 * Maximum overview zoom for a viewport and center latitude so the planet's limb stays visible.
 * Because MapLibre scales the globe radius by 1 / cos(lat), scaling by cos(lat) keeps the same
 * apparent sphere size across latitudes (~1.75–2.19 on 390×844, ~2.35–2.79 on 1280×800).
 */
export function computeOverviewMaxZoom(viewport: CameraViewport, centerLat: number): number {
  const maxDim = Math.max(1, viewport.width, viewport.height);
  const maxRPx = maxDim * OVERVIEW_MAX_RADIUS_RATIO;
  const clampedLat = Math.min(Math.abs(centerLat), MAX_VALID_LATITUDE);
  const cosLat = Math.max(Math.cos(clampedLat * RAD), 0.1);
  const rawCap = Math.log2((2 * Math.PI * maxRPx * cosLat) / 512);
  return Math.max(GLOBE_MIN_ZOOM, Math.min(GLOBE_OVERVIEW_MAX_ZOOM, rawCap));
}

export function flightEndpoints(flight: Flight): [LonLat, LonLat] {
  const end = flight.divertedTo ?? flight.destination;
  return [
    [flight.origin.lon, flight.origin.lat],
    [end.lon, end.lat],
  ];
}

function sphericalMidpoint(a: LonLat, b: LonLat): LonLat {
  const va = toUnitVec(a);
  const vb = toUnitVec(b);
  const mid: readonly [number, number, number] = [va[0] + vb[0], va[1] + vb[1], va[2] + vb[2]];
  const mNorm = norm(mid);
  return mNorm > 1e-6 ? fromUnitVec([mid[0] / mNorm, mid[1] / mNorm, mid[2] / mNorm]) : a;
}

function zoomForSpread(
  centerVec: readonly [number, number, number],
  centerLat: number,
  vecs: readonly (readonly [number, number, number])[],
  viewport: CameraViewport,
  padding: CameraPadding,
  maxZoom: number,
): number {
  let theta = 0;
  for (const v of vecs) {
    const ang = Math.acos(Math.max(-1, Math.min(1, dot(centerVec, v))));
    if (ang > theta) theta = ang;
  }
  const usableW = Math.max(1, viewport.width - padding.left - padding.right);
  const usableH = Math.max(1, viewport.height - padding.top - padding.bottom);
  const halfMin = Math.min(usableW, usableH) / 2;
  const sinTheta = Math.sin(Math.min(Math.max(theta, 1e-4), Math.PI / 2));
  const rPx = halfMin / sinTheta;
  const cosLat = Math.max(Math.cos(centerLat * RAD), 0.1);
  const rawZoom = Math.log2((2 * Math.PI * rPx * cosLat) / 512);
  return Math.max(GLOBE_MIN_ZOOM, Math.min(maxZoom, rawZoom));
}

/**
 * True at this zoom when every `required` point is framed (front side, off the limb, inside the padded
 * frame) and every other point is either inside the padded frame or hidden behind the limb.
 */
function overviewFits(
  zoom: number,
  centerVec: readonly [number, number, number],
  centerLat: number,
  vecs: readonly (readonly [number, number, number])[],
  required: readonly boolean[],
  viewport: CameraViewport,
  padding: CameraPadding,
): boolean {
  const halfW = Math.max(1, viewport.width - padding.left - padding.right) / 2 - OVERVIEW_EDGE_MARGIN_PX;
  const halfH = Math.max(1, viewport.height - padding.top - padding.bottom) / 2 - OVERVIEW_EDGE_MARGIN_PX;
  for (let i = 0; i < vecs.length; i++) {
    const p = projectGlobeOffset(centerVec, vecs[i] as Vec3, zoom, centerLat, viewport.height);
    if (!p.visible) {
      if (required[i]) return false;
      continue;
    }
    if (required[i] && p.radial > p.silhouette * OVERVIEW_LIMB_CLEARANCE) return false;
    if (Math.abs(p.x) > halfW || Math.abs(p.y) > halfH) return false;
  }
  return true;
}

type Vec3 = readonly [number, number, number];

/**
 * Approximate center of the smallest cap enclosing `vecs` (Bădoiu–Clarkson: step toward the farthest
 * point with a shrinking step). The cap center is where the sphere can grow largest before an
 * endpoint reaches the limb.
 */
function enclosingCapCenter(start: Vec3, vecs: readonly Vec3[]): Vec3 {
  let c: Vec3 = start;
  for (let i = 0; i < 64; i++) {
    let far: Vec3 = vecs[0] as Vec3;
    let farDot = 2;
    for (const v of vecs) {
      const d = dot(c, v);
      if (d < farDot) {
        farDot = d;
        far = v;
      }
    }
    const k = 1 / (i + 2);
    const m: Vec3 = [c[0] + (far[0] - c[0]) * k, c[1] + (far[1] - c[1]) * k, c[2] + (far[2] - c[2]) * k];
    const mn = norm(m);
    if (mn < 1e-9) break;
    c = [m[0] / mn, m[1] / mn, m[2] / mn];
  }
  return c;
}

/** Largest zoom in [lo, hi] where the points fit, scanning down from `hi` (the fit is not strictly monotone). */
function maxFittingZoom(
  lo: number,
  hi: number,
  centerVec: Vec3,
  centerLat: number,
  vecs: readonly Vec3[],
  required: readonly boolean[],
  viewport: CameraViewport,
  padding: CameraPadding,
): number | null {
  for (let z = hi; z >= lo; z -= ZOOM_SCAN_STEP) {
    if (overviewFits(z, centerVec, centerLat, vecs, required, viewport, padding)) return z;
  }
  return null;
}

/**
 * Raises a conservative `zoomForSpread` estimate (which treats the perspective sphere as orthographic
 * and leaves large empty bands around wide route sets) to the largest zoom where every endpoint still
 * projects inside the padded frame and off the limb, without exceeding the overview target diameter
 * (`OVERVIEW_TARGET_DIAMETER_RATIO` of the shorter viewport side) or `maxZoom`. Never lowers `baseZoom`,
 * so clustered flights keep their closer framing.
 *
 * With `allowRecenter`, the center may also move to the enclosing cap of the front-side endpoints (never
 * poleward of their mean latitude or `RECENTER_MAX_LAT_DEG`, so arcs keep bowing): endpoints on the far side of the globe pull the
 * centroid away from the visible routes, which otherwise sit against the limb.
 */
function liftOverviewZoom(
  baseZoom: number,
  center: LonLat,
  vecs: readonly Vec3[],
  viewport: CameraViewport,
  padding: CameraPadding,
  maxZoom: number,
  allowRecenter: boolean,
): GlobeCameraTarget {
  const base: GlobeCameraTarget = { center, zoom: baseZoom };
  const targetRadius = (OVERVIEW_TARGET_DIAMETER_RATIO * Math.min(viewport.width, viewport.height)) / 2;
  // Clustered routes already framed closer than the target sphere keep their framing.
  if (globeScreenRadiusPx(baseZoom, center[1], viewport.height) >= targetRadius) return base;
  const centerVec = toUnitVec(center);
  // Points already behind the limb at the base zoom stay hidden at any higher zoom (the visible cap
  // only shrinks), so they cannot be cropped by the lift. Every front point must remain framed.
  const front = vecs.filter((v) => projectGlobeOffset(centerVec, v, baseZoom, center[1], viewport.height).visible);
  if (front.length === 0) return base;

  const zoomCeiling = (lat: number): number =>
    Math.min(
      maxZoom,
      computeOverviewMaxZoom(viewport, lat),
      globeZoomForScreenRadius(targetRadius, lat, viewport.height),
    );

  const required = vecs.map((v) => front.includes(v));
  let best = base;
  const keep = maxFittingZoom(
    baseZoom,
    zoomCeiling(center[1]),
    centerVec,
    center[1],
    vecs,
    required,
    viewport,
    padding,
  );
  if (keep !== null && keep > best.zoom) best = { center, zoom: keep };

  if (allowRecenter && front.length > 1) {
    const cap = fromUnitVec(enclosingCapCenter(centerVec, front));
    let meanLat = 0;
    for (const v of front) meanLat += fromUnitVec(v)[1];
    meanLat /= front.length;
    const maxLat = Math.min(RECENTER_MAX_LAT_DEG, Math.abs(meanLat));
    // Endpoints just past the enclosing cap's limb (e.g. a far-side airport) can graze it: also try a
    // few nearby centers and keep the one that allows the largest sphere.
    for (const dLat of RECENTER_OFFSETS_DEG) {
      for (const dLon of RECENTER_OFFSETS_DEG) {
        const moved: LonLat = [cap[0] + dLon, Math.max(-maxLat, Math.min(maxLat, cap[1] + dLat))];
        const movedVec = toUnitVec(moved);
        // Zoom is Mercator-scaled, so the same zoom is a bigger sphere at a higher latitude: search from the minimum.
        const zoom = maxFittingZoom(
          GLOBE_MIN_ZOOM,
          zoomCeiling(moved[1]),
          movedVec,
          moved[1],
          vecs,
          required,
          viewport,
          padding,
        );
        if (
          zoom !== null &&
          globeScreenRadiusPx(zoom, moved[1], viewport.height) >
            globeScreenRadiusPx(best.zoom, best.center[1], viewport.height) + 0.5
        ) {
          best = { center: moved, zoom };
        }
      }
    }
  }
  return best;
}

/** Computes spherical-centroid center and zoom for a set of points on a globe. */
export function computeGlobeCamera(
  points: readonly LonLat[],
  viewport: CameraViewport,
  padding: CameraPadding,
  fallback?: LonLat,
  options?: GlobeCameraOptions,
): GlobeCameraTarget {
  if (points.length === 0) return DEFAULT_CAMERA;

  const vecs = points.map(toUnitVec);
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (const [x, y, z] of vecs) {
    sx += x;
    sy += y;
    sz += z;
  }
  const n = vecs.length;
  const mean: readonly [number, number, number] = [sx / n, sy / n, sz / n];
  const meanNorm = norm(mean);

  let centerVec: readonly [number, number, number];
  let center: LonLat;
  if (meanNorm < 0.2) {
    center = fallback ?? points[points.length - 1]!;
    centerVec = toUnitVec(center);
  } else {
    const rawCenter = fromUnitVec([mean[0] / meanNorm, mean[1] / meanNorm, mean[2] / meanNorm]);
    // A 3D chord centroid pulls latitude sharply poleward when longitudes cancel across an ocean
    // (e.g. 40–50°N airports averaging to 62°N), which flattens or inverts transatlantic arcs.
    // Anchor latitude on the points' mean latitude and ease slightly equatorward for wide east-west
    // spans so great-circle arcs bow visibly toward the pole instead of passing through camera nadir.
    let latSum = 0;
    for (const pt of points) latSum += pt[1];
    const meanLat = latSum / n;
    const polePull = Math.abs(rawCenter[1]) - Math.abs(meanLat);
    const equatorShift = polePull > 2 ? Math.min(8, polePull * 0.6) : 0;
    const adjustedLat = meanLat - Math.sign(meanLat) * equatorShift;
    center = [rawCenter[0], Math.max(-80, Math.min(80, adjustedLat))];
    centerVec = toUnitVec(center);
  }

  const maxZoom = options?.overview ? computeOverviewMaxZoom(viewport, center[1]) : GLOBE_MAX_ZOOM;
  const spreadZoom = zoomForSpread(centerVec, center[1], vecs, viewport, padding, maxZoom);
  if (options?.overview) return liftOverviewZoom(spreadZoom, center, vecs, viewport, padding, maxZoom, true);
  return { center, zoom: spreadZoom };
}

/**
 * Picks overview center, zoom (capped by `computeOverviewMaxZoom`), endpoints and active flight
 * endpoints from a FlightList.
 *
 * Overview framing rule:
 * 1. Center on the spherical centroid of all non-cancelled flight endpoints (falling back to the
 *    active or first flight midpoint when points are balanced around the sphere).
 * 2. If an active flight exists and its midpoint would lie near or behind the limb (> 75° from
 *    the centroid), re-center on the active flight's midpoint so the live arc stays front-and-center.
 * 3. Cap overview zoom at `computeOverviewMaxZoom(viewport, centerLat)` so the planetary limb
 *    stays readable; callers trust the spherical framing at the cap rather than zooming out past
 *    the cap for non-active flights.
 * 4. Wide route sets are then lifted (`liftOverviewZoom`) until the sphere spans ~93 % of the shorter
 *    viewport side, recentering on the front-side endpoints if far-side ones skewed the centroid.
 *    Clustered routes already above that size are left as they were.
 */
export function cameraForFlightList(
  list: FlightList,
  viewport: CameraViewport,
  padding: CameraPadding,
): { target: GlobeCameraTarget; points: LonLat[]; activePoints: LonLat[]; maxZoom: number } {
  const all = [...list.upcoming, ...list.past].filter((f) => f.status !== 'cancelled');
  const points: LonLat[] = [];
  for (const f of all) {
    const [a, b] = flightEndpoints(f);
    points.push(a, b);
  }
  const active = list.upcoming.find((f) => f.status === 'active');
  const activePoints: LonLat[] = active ? [...flightEndpoints(active)] : [];
  const refFlight = active ?? list.upcoming[0] ?? list.past[0];
  const fallback = refFlight ? sphericalMidpoint(...flightEndpoints(refFlight)) : undefined;

  let target = computeGlobeCamera(points, viewport, padding, fallback, { overview: true });
  if (active && fallback) {
    const activeMidVec = toUnitVec(fallback);
    if (dot(toUnitVec(target.center), activeMidVec) < ACTIVE_FRONT_COS_MIN) {
      const maxZoom = computeOverviewMaxZoom(viewport, fallback[1]);
      const activeVecs = activePoints.map(toUnitVec);
      const spreadZoom = zoomForSpread(activeMidVec, fallback[1], activeVecs, viewport, padding, maxZoom);
      target = liftOverviewZoom(spreadZoom, fallback, activeVecs, viewport, padding, maxZoom, false);
    }
  }
  const maxZoom = computeOverviewMaxZoom(viewport, target.center[1]);
  return { target, points, activePoints, maxZoom };
}
