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

export function useRoute(): RouteId {
  const [route, setRoute] = useState<RouteId>(() => parseRoute(window.location.hash));

  useEffect(() => {
    const onHashChange = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  return route;
}
