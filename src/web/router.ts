import { useEffect, useState } from 'preact/hooks';

export type RouteId = 'flights' | 'flights-new' | 'globe' | 'passport' | 'settings';
export type TabId = 'flights' | 'globe' | 'passport' | 'settings';

export function parseRoute(hash: string): RouteId {
  const cleaned = (hash.replace(/^#\/?/, '').split(/[?#]/)[0] ?? '').replace(/\/+$/, '');
  if (cleaned === 'flights/new') return 'flights-new';
  if (cleaned === 'globe' || cleaned === 'passport' || cleaned === 'settings' || cleaned === 'flights') {
    return cleaned;
  }
  return 'flights';
}

export function parseFlightFocusId(hash: string): string | null {
  const cleaned = (hash.replace(/^#\/?/, '').split(/[?#]/)[0] ?? '').replace(/\/+$/, '');
  const seg = cleaned.startsWith('flights/') ? cleaned.slice(8) : '';
  if (!seg || seg === 'new' || seg.includes('/')) return null;
  try {
    return decodeURIComponent(seg);
  } catch {
    return null;
  }
}

export function routeHref(route: RouteId): string {
  return route === 'flights-new' ? '#/flights/new' : `#/${route}`;
}

export function activeTab(route: RouteId): TabId {
  return route === 'flights-new' ? 'flights' : route;
}

export function navigate(route: RouteId): void {
  const next = routeHref(route);
  if (window.location.hash !== next) {
    window.location.hash = next;
  }
}

function useHashValue<T>(parse: (hash: string) => T): T {
  const [val, setVal] = useState<T>(() => parse(window.location.hash));
  useEffect(() => {
    const onHashChange = () => setVal(parse(window.location.hash));
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [parse]);
  return val;
}

export const useRoute = (): RouteId => useHashValue(parseRoute);
export const useFlightFocusId = (): string | null => useHashValue(parseFlightFocusId);
