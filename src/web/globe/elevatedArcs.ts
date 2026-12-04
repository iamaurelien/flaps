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

/** Smooth arch altitude (meters) at normalized route fraction `t` ∈ [0, 1]. */
export function arcElevationMeters(t: number, distKm: number, peakAltitudeM = DEFAULT_ARC_ALTITUDE_M): number {
  const clamped = Math.max(0, Math.min(1, t));
  const peak = Math.min(peakAltitudeM, Math.max(45_000, distKm * 135));
  return peak * Math.sin(Math.PI * clamped);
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

export interface BuiltArcMesh {
  vertices: Float32Array<ArrayBuffer>;
  vertexCount: number;
  indexById: Map<string, number>;
}

export interface ArcMeshBuilder {
  readonly count: number;
  /** Writes arc `idx` into the pre-allocated TRIANGLE_STRIP vertex buffer. */
  appendArc: (idx: number) => void;
  finish: () => BuiltArcMesh;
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
  const prepared: Array<{ coords: LonLat[]; distKm: number; kindCode: number; arcIndex: number }> = [];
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
    prepared.push({ coords, distKm, kindCode, arcIndex: i });
  }

  const vertices = new Float32Array(totalVertices * FLOATS_PER_VERTEX);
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
    const { coords, distKm, kindCode, arcIndex } = arc;
    const n = coords.length;
    const steps = n - 1;
    const peak = Math.min(peakAltitudeM, Math.max(45_000, distKm * 135));
    const invGlobeR = 1 / GLOBE_RADIUS_M;
    const meta1 = arcIndex * 4 + kindCode;

    // Precompute lifted 3D positions for this arc into flat scratch arrays (1 small allocation per arc).
    const xs = new Float64Array(n);
    const ys = new Float64Array(n);
    const zs = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const pt = coords[i];
      if (!pt) continue;
      const r = 1 + peak * Math.sin((Math.PI * i) / steps) * invGlobeR;
      const lonR = pt[0] * RAD;
      const latR = pt[1] * RAD;
      const cosL = Math.cos(latR);
      xs[i] = r * cosL * Math.sin(lonR);
      ys[i] = r * Math.sin(latR);
      zs[i] = r * cosL * Math.cos(lonR);
    }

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

      vertices[cursor++] = xs[0] ?? 0;
      vertices[cursor++] = ys[0] ?? 0;
      vertices[cursor++] = zs[0] ?? 0;
      vertices[cursor++] = xs[1] ?? 0;
      vertices[cursor++] = ys[1] ?? 0;
      vertices[cursor++] = zs[1] ?? 0;
      vertices[cursor++] = -1;
      vertices[cursor++] = meta1;
    }

    for (let i = 0; i < n; i++) {
      const px = xs[i] ?? 0;
      const py = ys[i] ?? 0;
      const pz = zs[i] ?? 0;
      const isLast = i === steps;
      const ox = isLast ? (xs[i - 1] ?? px) : (xs[i + 1] ?? px);
      const oy = isLast ? (ys[i - 1] ?? py) : (ys[i + 1] ?? py);
      const oz = isLast ? (zs[i - 1] ?? pz) : (zs[i + 1] ?? pz);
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
    finish: () => ({ vertices, vertexCount: totalVertices, indexById }),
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
  let selectedId: string | null = null;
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
      gl.uniformMatrix4fv(uMvp, false, mvp);
      gl.uniform4f(uClip, pd.clippingPlane[0], pd.clippingPlane[1], pd.clippingPlane[2], pd.clippingPlane[3]);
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
  };
}
