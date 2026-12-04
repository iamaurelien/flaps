import type { CustomLayerInterface, CustomRenderMethodInput, Map as MapLibreMap } from 'maplibre-gl';
import type { ArcFeature, ArcFeatureCollection } from '../../shared/arcs.ts';
import { haversineKm } from '../../shared/geo.ts';
import type { LonLat } from '../../shared/geodesic.ts';
import type { GlobePalette } from './style.ts';

export const ELEVATED_ARCS_LAYER_ID = 'flight-arcs-3d';

const GLOBE_RADIUS_M = 6_371_008.8;
const RAD = Math.PI / 180;
/**
 * Constant cruise peak altitude (meters above sphere surface) for long-haul 3D arcs (~5.3 % of Earth radius).
 * Short hops (< 2 500 km) scale down smoothly so they do not spike vertically.
 */
export const DEFAULT_ARC_ALTITUDE_M = 340_000;
/** Click/tap hit-test tolerance (CSS pixels) around the projected elevated 3D ribbon. */
export const ELEVATED_ARC_HIT_TOLERANCE_PX = 14;
/** Floats per vertex: pos(3) + other(3) + meta(2: signed side/dir, arcIndex*4+kind). */
const FLOATS_PER_VERTEX = 8;

const VERTEX_SHADER = `
precision highp float;
attribute vec3 a_pos;
attribute vec3 a_other;
attribute vec2 a_meta;

uniform mat4 u_mvp;
uniform vec4 u_clipping_plane;
uniform vec2 u_viewport;
uniform float u_dpr;
uniform float u_selected_index;
uniform vec4 u_color_past;
uniform vec4 u_color_upcoming;
uniform vec4 u_color_active;
uniform vec4 u_color_selected;

varying vec4 v_color;
varying float v_edge;
varying float v_vis;

void main() {
  vec4 clipA = u_mvp * vec4(a_pos, 1.0);
  vec4 clipB = u_mvp * vec4(a_other, 1.0);
  vec2 ndcA = clipA.xy / max(clipA.w, 1e-5);
  vec2 ndcB = clipB.xy / max(clipB.w, 1e-5);

  float side = a_meta.x >= 0.0 ? 1.0 : -1.0;
  float dir = abs(a_meta.x) > 1.5 ? -1.0 : 1.0;
  vec2 segPx = (ndcB - ndcA) * u_viewport * 0.5 * dir;
  float segLen = length(segPx);
  vec2 tangent = segLen > 1e-4 ? segPx / segLen : vec2(1.0, 0.0);
  vec2 normal = vec2(-tangent.y, tangent.x);

  float kind = mod(a_meta.y, 4.0);
  float arcIdx = floor(a_meta.y * 0.25);
  bool isSel = u_selected_index >= -0.5 && abs(arcIdx - u_selected_index) < 0.5;
  float widthPx = isSel
    ? (kind < 0.5 ? 2.6 : 3.2)
    : (kind > 1.5 ? 2.6 : (kind > 0.5 ? 2.1 : 1.5));
  float halfPx = (widthPx * 0.5 + 0.75) * u_dpr;
  vec2 offsetNdc = normal * (side * halfPx) / (u_viewport * 0.5);

  gl_Position = vec4(ndcA + offsetNdc, 0.0, 1.0);
  v_edge = side * (halfPx / max(widthPx * 0.5 * u_dpr, 0.5));
  v_vis = dot(a_pos, u_clipping_plane.xyz) + u_clipping_plane.w;

  if (isSel) {
    v_color = vec4(u_color_selected.rgb, 1.0);
  } else if (kind > 1.5) {
    v_color = vec4(u_color_active.rgb, 1.0);
  } else if (kind > 0.5) {
    v_color = vec4(u_color_upcoming.rgb, 0.96);
  } else {
    v_color = vec4(u_color_past.rgb, 0.68);
  }
}
`;

const FRAGMENT_SHADER = `
precision mediump float;
varying vec4 v_color;
varying float v_edge;
varying float v_vis;

void main() {
  if (v_vis < 0.0) discard;
  float aa = 1.0 - smoothstep(0.65, 1.15, abs(v_edge));
  float alpha = v_color.a * aa;
  if (alpha < 0.01) discard;
  gl_FragColor = vec4(v_color.rgb, alpha);
}
`;

/** Peak cruise altitude (meters) for an arc of length `distKm`. Single source of truth for mesh & tests. */
export function arcPeakAltitudeMeters(distKm: number, peakAltitudeM = DEFAULT_ARC_ALTITUDE_M): number {
  return Math.min(peakAltitudeM, Math.max(45_000, distKm * 135));
}

/** Smooth arch altitude (meters) at normalized route fraction `t` ∈ [0, 1]. */
export function arcElevationMeters(t: number, distKm: number, peakAltitudeM = DEFAULT_ARC_ALTITUDE_M): number {
  const clamped = Math.max(0, Math.min(1, t));
  return arcPeakAltitudeMeters(distKm, peakAltitudeM) * Math.sin(Math.PI * clamped);
}

/** Converts (lon, lat, altitudeMeters) to MapLibre's 3D unit-globe coordinate space. */
export function lonLatAltToGlobeVec3(lon: number, lat: number, altitudeM: number): readonly [number, number, number] {
  const lonRad = lon * RAD;
  const latRad = lat * RAD;
  const r = 1 + altitudeM / GLOBE_RADIUS_M;
  const cosLat = Math.cos(latRad);
  return [r * cosLat * Math.sin(lonRad), r * Math.sin(latRad), r * cosLat * Math.cos(lonRad)];
}

/** Flattens a LineString or antimeridian-split MultiLineString into one continuous point sequence. */
function flattenFeatureCoords(feature: ArcFeature): LonLat[] {
  if (feature.geometry.type === 'LineString') return feature.geometry.coordinates;
  const out: LonLat[] = [];
  for (const seg of feature.geometry.coordinates) {
    for (let i = 0; i < seg.length; i++) {
      const pt = seg[i];
      if (!pt) continue;
      if (i === 0 && out.length > 0 && Math.abs(pt[0]) === 180) continue;
      out.push(pt);
    }
  }
  return out;
}

/** Parses a CSS hex color (`#rgb` or `#rrggbb`) into normalized RGBA floats for WebGL uniforms. */
export function parseHexRgba(
  color: string,
  fallback: readonly [number, number, number],
): [number, number, number, number] {
  const m = color.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m?.[1]) return [fallback[0], fallback[1], fallback[2], 1];
  const hex =
    m[1].length === 3
      ? m[1]
          .split('')
          .map((c) => c + c)
          .join('')
      : m[1];
  const n = Number.parseInt(hex, 16);
  return [((n >> 16) & 0xff) / 255, ((n >> 8) & 0xff) / 255, (n & 0xff) / 255, 1];
}

export interface ElevatedArcPolyline {
  id: string;
  /** 0 = past, 1 = upcoming, 2 = active (upcoming/active wins close hit-test ties over past). */
  kindCode: number;
  /** Packed lifted 3D globe coordinates `[x0, y0, z0, x1, y1, z1, ...]`. */
  points3d: Float32Array<ArrayBuffer>;
}

export interface BuiltArcMesh {
  vertices: Float32Array<ArrayBuffer>;
  vertexCount: number;
  indexById: Map<string, number>;
  hitPolylines: ElevatedArcPolyline[];
}

export interface ArcMeshBuilder {
  readonly count: number;
  /** Writes arc `idx` into the pre-allocated TRIANGLE_STRIP vertex buffer. */
  appendArc: (idx: number) => void;
  finish: () => BuiltArcMesh;
}

export interface CssViewport {
  width: number;
  height: number;
}

export interface ProjectedPoint {
  x: number;
  y: number;
  visible: boolean;
}

/** Projects a 3D unit-globe point through MapLibre's column-major MVP matrix into CSS pixel coordinates. */
export function projectGlobeVec3ToCss(
  x: number,
  y: number,
  z: number,
  mvp: ArrayLike<number>,
  clippingPlane: ArrayLike<number>,
  viewport: CssViewport,
): ProjectedPoint | null {
  const cw = (mvp[3] ?? 0) * x + (mvp[7] ?? 0) * y + (mvp[11] ?? 0) * z + (mvp[15] ?? 0);
  if (cw <= 1e-5) return null;
  const cx = (mvp[0] ?? 0) * x + (mvp[4] ?? 0) * y + (mvp[8] ?? 0) * z + (mvp[12] ?? 0);
  const cy = (mvp[1] ?? 0) * x + (mvp[5] ?? 0) * y + (mvp[9] ?? 0) * z + (mvp[13] ?? 0);
  const vis =
    x * (clippingPlane[0] ?? 0) + y * (clippingPlane[1] ?? 0) + z * (clippingPlane[2] ?? 0) + (clippingPlane[3] ?? 0);
  return {
    x: ((cx / cw) * 0.5 + 0.5) * viewport.width,
    y: (0.5 - (cy / cw) * 0.5) * viewport.height,
    visible: vis >= 0,
  };
}

/**
 * Hit-tests a click/tap in CSS pixels against the projected elevated 3D ribbons.
 * Matches the visible ribbon instead of the surface ground track (which can sit 28–44 px lower).
 */
export function hitTestElevatedArcs(
  point: { x: number; y: number },
  polylines: readonly ElevatedArcPolyline[],
  mvp: ArrayLike<number>,
  clippingPlane: ArrayLike<number>,
  viewport: CssViewport,
  tolerancePx = ELEVATED_ARC_HIT_TOLERANCE_PX,
): string | null {
  if (polylines.length === 0 || viewport.width <= 0 || viewport.height <= 0) return null;
  const px = point.x;
  const py = point.y;
  const tolSq = tolerancePx * tolerancePx;
  let bestId: string | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (const poly of polylines) {
    const pts = poly.points3d;
    const count = pts.length / 3;
    if (count < 2) continue;
    let prev = projectGlobeVec3ToCss(pts[0] ?? 0, pts[1] ?? 0, pts[2] ?? 0, mvp, clippingPlane, viewport);
    let minDistSq = Number.POSITIVE_INFINITY;

    for (let i = 1; i < count; i++) {
      const o = i * 3;
      const curr = projectGlobeVec3ToCss(pts[o] ?? 0, pts[o + 1] ?? 0, pts[o + 2] ?? 0, mvp, clippingPlane, viewport);
      if (prev && curr && (prev.visible || curr.visible)) {
        const ax = prev.x;
        const ay = prev.y;
        const bx = curr.x;
        const by = curr.y;
        const minX = ax < bx ? ax : bx;
        const maxX = ax > bx ? ax : bx;
        const minY = ay < by ? ay : by;
        const maxY = ay > by ? ay : by;
        if (
          px >= minX - tolerancePx &&
          px <= maxX + tolerancePx &&
          py >= minY - tolerancePx &&
          py <= maxY + tolerancePx
        ) {
          const dx = bx - ax;
          const dy = by - ay;
          const lenSq = dx * dx + dy * dy;
          const t = lenSq > 1e-6 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq)) : 0;
          const rx = px - (ax + t * dx);
          const ry = py - (ay + t * dy);
          const dSq = rx * rx + ry * ry;
          if (dSq < minDistSq) minDistSq = dSq;
        }
      }
      prev = curr;
    }

    if (minDistSq <= tolSq) {
      // Upcoming/active ribbons render above past ribbons: give them a slight priority tie-breaker.
      const score = Math.sqrt(minDistSq) - (poly.kindCode > 0 ? 3 : 0);
      if (score < bestScore) {
        bestScore = score;
        bestId = poly.id;
      }
    }
  }

  return bestId;
}

/**
 * Prepares a chunkable TRIANGLE_STRIP builder (2 vertices per geodesic point + 2 degenerate join
 * vertices between arcs) so `applyFlights` yields every SLICE_MS and keeps VBO size ~1.5 MB for 200 arcs.
 */
export function createElevatedArcsMeshBuilder(
  data: ArcFeatureCollection,
  peakAltitudeM = DEFAULT_ARC_ALTITUDE_M,
): ArcMeshBuilder {
  const indexById = new Map<string, number>();
  const prepared: Array<{ id: string; coords: LonLat[]; distKm: number; kindCode: number; arcIndex: number }> = [];
  let totalVertices = 0;

  for (let i = 0; i < data.features.length; i++) {
    const f = data.features[i];
    if (!f) continue;
    const coords = flattenFeatureCoords(f);
    if (coords.length < 2) continue;
    const first = coords[0];
    const last = coords[coords.length - 1];
    if (!first || !last) continue;
    const distKm = haversineKm(first[1], first[0], last[1], last[0]);
    const kindCode = f.properties.kind === 'active' ? 2 : f.properties.kind === 'upcoming' ? 1 : 0;
    indexById.set(f.id, i);
    if (prepared.length > 0) totalVertices += 2; // Degenerate bridge between separate arcs.
    totalVertices += coords.length * 2;
    prepared.push({ id: f.id, coords, distKm, kindCode, arcIndex: i });
  }

  const vertices = new Float32Array(totalVertices * FLOATS_PER_VERTEX);
  const hitPolylines: ElevatedArcPolyline[] = [];
  let cursor = 0;
  let hasPriorArc = false;
  let lastX = 0;
  let lastY = 0;
  let lastZ = 0;
  let lastOx = 0;
  let lastOy = 0;
  let lastOz = 0;
  let lastMeta1 = 0;

  const appendArc = (idx: number) => {
    const arc = prepared[idx];
    if (!arc) return;
    const { id, coords, distKm, kindCode, arcIndex } = arc;
    const n = coords.length;
    const steps = n - 1;
    const invGlobeR = 1 / GLOBE_RADIUS_M;
    const meta1 = arcIndex * 4 + kindCode;

    // Precompute lifted 3D positions via the single altitude formula and keep them for ribbon hit-testing.
    const points3d = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const pt = coords[i];
      if (!pt) continue;
      const r = 1 + arcElevationMeters(i / steps, distKm, peakAltitudeM) * invGlobeR;
      const lonR = pt[0] * RAD;
      const latR = pt[1] * RAD;
      const cosL = Math.cos(latR);
      const o = i * 3;
      points3d[o] = r * cosL * Math.sin(lonR);
      points3d[o + 1] = r * Math.sin(latR);
      points3d[o + 2] = r * cosL * Math.cos(lonR);
    }
    hitPolylines.push({ id, kindCode, points3d });

    if (hasPriorArc) {
      // Degenerate bridge: repeat last vertex of previous arc, then first vertex of this arc.
      vertices[cursor++] = lastX;
      vertices[cursor++] = lastY;
      vertices[cursor++] = lastZ;
      vertices[cursor++] = lastOx;
      vertices[cursor++] = lastOy;
      vertices[cursor++] = lastOz;
      vertices[cursor++] = 2;
      vertices[cursor++] = lastMeta1;

      vertices[cursor++] = points3d[0] ?? 0;
      vertices[cursor++] = points3d[1] ?? 0;
      vertices[cursor++] = points3d[2] ?? 0;
      vertices[cursor++] = points3d[3] ?? 0;
      vertices[cursor++] = points3d[4] ?? 0;
      vertices[cursor++] = points3d[5] ?? 0;
      vertices[cursor++] = -1;
      vertices[cursor++] = meta1;
    }

    for (let i = 0; i < n; i++) {
      const o = i * 3;
      const px = points3d[o] ?? 0;
      const py = points3d[o + 1] ?? 0;
      const pz = points3d[o + 2] ?? 0;
      const isLast = i === steps;
      const oo = isLast ? (i - 1) * 3 : (i + 1) * 3;
      const ox = points3d[oo] ?? px;
      const oy = points3d[oo + 1] ?? py;
      const oz = points3d[oo + 2] ?? pz;
      const sideNeg = isLast ? -2 : -1;
      const sidePos = isLast ? 2 : 1;

      vertices[cursor++] = px;
      vertices[cursor++] = py;
      vertices[cursor++] = pz;
      vertices[cursor++] = ox;
      vertices[cursor++] = oy;
      vertices[cursor++] = oz;
      vertices[cursor++] = sideNeg;
      vertices[cursor++] = meta1;

      vertices[cursor++] = px;
      vertices[cursor++] = py;
      vertices[cursor++] = pz;
      vertices[cursor++] = ox;
      vertices[cursor++] = oy;
      vertices[cursor++] = oz;
      vertices[cursor++] = sidePos;
      vertices[cursor++] = meta1;

      if (isLast) {
        lastX = px;
        lastY = py;
        lastZ = pz;
        lastOx = ox;
        lastOy = oy;
        lastOz = oz;
        lastMeta1 = meta1;
      }
    }
    hasPriorArc = true;
  };

  return {
    count: prepared.length,
    appendArc,
    finish: () => ({ vertices, vertexCount: totalVertices, indexById, hitPolylines }),
  };
}

/** Builds a single interleaved TRIANGLE_STRIP buffer for all flight arcs synchronously. */
export function buildElevatedArcsMesh(
  data: ArcFeatureCollection,
  peakAltitudeM = DEFAULT_ARC_ALTITUDE_M,
): BuiltArcMesh {
  const builder = createElevatedArcsMeshBuilder(data, peakAltitudeM);
  for (let i = 0; i < builder.count; i++) builder.appendArc(i);
  return builder.finish();
}

export interface ElevatedArcsController {
  layer: CustomLayerInterface;
  setData: (data: ArcFeatureCollection) => void;
  setMesh: (mesh: BuiltArcMesh) => void;
  setSelectedId: (id: string | null) => void;
  setPalette: (palette: GlobePalette) => void;
  hitTest: (point: { x: number; y: number }, tolerancePx?: number) => string | null;
  projectArcPoint: (flightId: string, fraction?: number) => { x: number; y: number } | null;
  getVertexCount: () => number;
}

function compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

/** Creates the MapLibre CustomLayerInterface rendering 3D elevated geodesic ribbons above the sphere. */
export function createElevatedArcsController(
  initialPalette: GlobePalette,
  peakAltitudeM = DEFAULT_ARC_ALTITUDE_M,
): ElevatedArcsController {
  let mapRef: MapLibreMap | null = null;
  let program: WebGLProgram | null = null;
  let vbo: WebGLBuffer | null = null;
  let vao: WebGLVertexArrayObject | null = null;
  let dirtyBuffer = false;
  let vertices = new Float32Array(0);
  let vertexCount = 0;
  let indexById = new Map<string, number>();
  let hitPolylines: ElevatedArcPolyline[] = [];
  let selectedId: string | null = null;
  let lastMvp: Float32Array<ArrayBuffer> | null = null;
  let lastClip: [number, number, number, number] = [0, 0, 0, 1];
  let lastViewportCss: CssViewport = { width: 0, height: 0 };
  let lastProjectionTransition = 0;
  let colorPast = parseHexRgba(initialPalette.arcPast, [0.52, 0.57, 0.64]);
  let colorUpcoming = parseHexRgba(initialPalette.arcUpcoming, [0.2, 0.75, 0.82]);
  let colorActive = parseHexRgba(initialPalette.arcActive, [0.2, 0.75, 0.82]);
  let colorSelected = parseHexRgba(initialPalette.arcSelected, [0.93, 0.95, 0.96]);

  let aPos = -1;
  let aOther = -1;
  let aMeta = -1;
  let uMvp: WebGLUniformLocation | null = null;
  let uClip: WebGLUniformLocation | null = null;
  let uViewport: WebGLUniformLocation | null = null;
  let uDpr: WebGLUniformLocation | null = null;
  let uSelected: WebGLUniformLocation | null = null;
  let uPast: WebGLUniformLocation | null = null;
  let uUpcoming: WebGLUniformLocation | null = null;
  let uActive: WebGLUniformLocation | null = null;
  let uSelColor: WebGLUniformLocation | null = null;

  const isWebGL2 = (gl: WebGLRenderingContext): gl is WebGL2RenderingContext =>
    typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;

  const bindAttributes = (gl: WebGLRenderingContext) => {
    const stride = FLOATS_PER_VERTEX * 4;
    if (aPos >= 0) {
      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, stride, 0);
    }
    if (aOther >= 0) {
      gl.enableVertexAttribArray(aOther);
      gl.vertexAttribPointer(aOther, 3, gl.FLOAT, false, stride, 12);
    }
    if (aMeta >= 0) {
      gl.enableVertexAttribArray(aMeta);
      gl.vertexAttribPointer(aMeta, 2, gl.FLOAT, false, stride, 24);
    }
  };

  const uploadBuffer = (gl: WebGLRenderingContext) => {
    if (!vbo) vbo = gl.createBuffer();
    if (!vbo) return;
    if (isWebGL2(gl) && vao) gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    if (isWebGL2(gl) && vao) {
      bindAttributes(gl);
      gl.bindVertexArray(null);
    }
    dirtyBuffer = false;
  };

  const layer: CustomLayerInterface = {
    id: ELEVATED_ARCS_LAYER_ID,
    type: 'custom',
    renderingMode: '3d',
    onAdd(map, gl) {
      mapRef = map;
      // Clear any stale handles from a lost WebGL context before recreating GPU resources.
      program = null;
      vbo = null;
      vao = null;
      dirtyBuffer = true;
      const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
      const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
      if (!vs || !fs) return;
      const prog = gl.createProgram();
      if (!prog) return;
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        gl.deleteProgram(prog);
        return;
      }
      program = prog;
      aPos = gl.getAttribLocation(prog, 'a_pos');
      aOther = gl.getAttribLocation(prog, 'a_other');
      aMeta = gl.getAttribLocation(prog, 'a_meta');
      uMvp = gl.getUniformLocation(prog, 'u_mvp');
      uClip = gl.getUniformLocation(prog, 'u_clipping_plane');
      uViewport = gl.getUniformLocation(prog, 'u_viewport');
      uDpr = gl.getUniformLocation(prog, 'u_dpr');
      uSelected = gl.getUniformLocation(prog, 'u_selected_index');
      uPast = gl.getUniformLocation(prog, 'u_color_past');
      uUpcoming = gl.getUniformLocation(prog, 'u_color_upcoming');
      uActive = gl.getUniformLocation(prog, 'u_color_active');
      uSelColor = gl.getUniformLocation(prog, 'u_color_selected');
      vbo = gl.createBuffer();
      vao = isWebGL2(gl) ? gl.createVertexArray() : null;
      if (vertexCount > 0) uploadBuffer(gl);
    },
    render(gl, options: CustomRenderMethodInput) {
      if (!program || vertexCount === 0) return;
      const pd = options.defaultProjectionData;
      lastProjectionTransition = pd.projectionTransition;
      if (pd.projectionTransition < 0.5) return;
      if (dirtyBuffer || !vbo) uploadBuffer(gl);
      if (!vbo) return;

      gl.useProgram(program);
      if (isWebGL2(gl) && vao) {
        gl.bindVertexArray(vao);
      } else {
        gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
        bindAttributes(gl);
      }

      const canvas = gl.canvas;
      const dpr = mapRef ? mapRef.getPixelRatio() : 1;
      const mvp = pd.mainMatrix instanceof Float32Array ? pd.mainMatrix : new Float32Array(pd.mainMatrix);
      if (!lastMvp) lastMvp = new Float32Array(16);
      lastMvp.set(mvp);
      lastClip = [pd.clippingPlane[0], pd.clippingPlane[1], pd.clippingPlane[2], pd.clippingPlane[3]];
      lastViewportCss = { width: (canvas.width || 1) / dpr, height: (canvas.height || 1) / dpr };

      gl.uniformMatrix4fv(uMvp, false, mvp);
      gl.uniform4f(uClip, lastClip[0], lastClip[1], lastClip[2], lastClip[3]);
      gl.uniform2f(uViewport, canvas.width || 1, canvas.height || 1);
      gl.uniform1f(uDpr, dpr);
      const selIdx = selectedId !== null ? (indexById.get(selectedId) ?? -1) : -1;
      gl.uniform1f(uSelected, selIdx);

      gl.uniform4f(uPast, colorPast[0], colorPast[1], colorPast[2], colorPast[3]);
      gl.uniform4f(uUpcoming, colorUpcoming[0], colorUpcoming[1], colorUpcoming[2], colorUpcoming[3]);
      gl.uniform4f(uActive, colorActive[0], colorActive[1], colorActive[2], colorActive[3]);
      gl.uniform4f(uSelColor, colorSelected[0], colorSelected[1], colorSelected[2], colorSelected[3]);

      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, vertexCount);
      if (isWebGL2(gl) && vao) gl.bindVertexArray(null);
    },
    onRemove(_map, gl) {
      if (isWebGL2(gl) && vao) gl.deleteVertexArray(vao);
      if (vbo) gl.deleteBuffer(vbo);
      if (program) gl.deleteProgram(program);
      vao = null;
      vbo = null;
      program = null;
      mapRef = null;
    },
  };

  const applyMesh = (built: BuiltArcMesh) => {
    vertices = built.vertices;
    vertexCount = built.vertexCount;
    indexById = built.indexById;
    hitPolylines = built.hitPolylines;
    dirtyBuffer = true;
    mapRef?.triggerRepaint();
  };

  return {
    layer,
    setData: (data) => applyMesh(buildElevatedArcsMesh(data, peakAltitudeM)),
    setMesh: applyMesh,
    setSelectedId: (id) => {
      if (selectedId === id) return;
      selectedId = id;
      mapRef?.triggerRepaint();
    },
    setPalette: (next) => {
      colorPast = parseHexRgba(next.arcPast, [0.52, 0.57, 0.64]);
      colorUpcoming = parseHexRgba(next.arcUpcoming, [0.2, 0.75, 0.82]);
      colorActive = parseHexRgba(next.arcActive, [0.2, 0.75, 0.82]);
      colorSelected = parseHexRgba(next.arcSelected, [0.93, 0.95, 0.96]);
      mapRef?.triggerRepaint();
    },
    hitTest: (point, tolerancePx = ELEVATED_ARC_HIT_TOLERANCE_PX) => {
      if (!lastMvp || lastProjectionTransition < 0.5) return null;
      return hitTestElevatedArcs(point, hitPolylines, lastMvp, lastClip, lastViewportCss, tolerancePx);
    },
    projectArcPoint: (flightId, fraction = 0.5) => {
      if (!lastMvp || lastProjectionTransition < 0.5) return null;
      const poly = hitPolylines.find((p) => p.id === flightId);
      if (!poly || poly.points3d.length < 3) return null;
      const count = poly.points3d.length / 3;
      const idx = Math.max(0, Math.min(count - 1, Math.round(fraction * (count - 1))));
      const o = idx * 3;
      const p = projectGlobeVec3ToCss(
        poly.points3d[o] ?? 0,
        poly.points3d[o + 1] ?? 0,
        poly.points3d[o + 2] ?? 0,
        lastMvp,
        lastClip,
        lastViewportCss,
      );
      return p?.visible ? { x: p.x, y: p.y } : null;
    },
    getVertexCount: () => vertexCount,
  };
}
