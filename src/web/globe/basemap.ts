export const OPENFREEMAP_TILEJSON_URL = 'https://tiles.openfreemap.org/planet';
export const OPENFREEMAP_TILE_PREFIX = 'https://tiles.openfreemap.org/planet/';
export const GLOBE_MAX_ZOOM = 6;

export interface ValidatedTileSource {
  tiles: string[];
  minzoom: number;
  maxzoom: number;
}

export function validateTileJson(raw: unknown): ValidatedTileSource {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as { tiles?: unknown; minzoom?: unknown; maxzoom?: unknown };
  if (!Array.isArray(obj.tiles) || obj.tiles.length === 0) throw new Error('TileJSON missing tiles');
  const tiles = obj.tiles.map((u) => {
    if (typeof u !== 'string' || !u.startsWith(OPENFREEMAP_TILE_PREFIX)) throw new Error('Tile URL outside /planet/');
    return u;
  });
  const minzoom = typeof obj.minzoom === 'number' && Number.isFinite(obj.minzoom) ? Math.max(0, obj.minzoom) : 0;
  const rawMax = typeof obj.maxzoom === 'number' && Number.isFinite(obj.maxzoom) ? obj.maxzoom : GLOBE_MAX_ZOOM;
  return { tiles, minzoom, maxzoom: Math.min(GLOBE_MAX_ZOOM, Math.max(minzoom, rawMax)) };
}

export async function fetchOpenFreeMapSource(signal?: AbortSignal): Promise<ValidatedTileSource> {
  const timeout = AbortSignal.timeout(5000);
  const res = await fetch(OPENFREEMAP_TILEJSON_URL, {
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!res.ok) throw new Error(`TileJSON HTTP ${res.status}`);
  return validateTileJson(await res.json());
}
