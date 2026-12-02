export type FetchStrategy = 'bypass' | 'cache-first' | 'network-first';

export interface RequestInfoLike {
  url: string;
  method: string;
  mode: string;
}

export function isApiPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/') || pathname === '/healthz';
}

export function classifyRequest(
  req: RequestInfoLike,
  origin: string,
  precacheUrls: ReadonlySet<string>,
): FetchStrategy {
  if (req.method !== 'GET') return 'bypass';

  let parsed: URL;
  try {
    parsed = new URL(req.url);
  } catch {
    return 'bypass';
  }

  if (parsed.origin !== origin) return 'bypass';
  if (isApiPath(parsed.pathname)) return 'bypass';
  if (req.mode === 'navigate') return 'network-first';
  if (precacheUrls.has(parsed.pathname)) return 'cache-first';
  return 'bypass';
}
