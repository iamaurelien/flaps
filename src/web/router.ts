import { useEffect, useState } from 'preact/hooks';

export type RouteId = 'flights' | 'globe' | 'passport' | 'settings';

const ROUTES: readonly RouteId[] = ['flights', 'globe', 'passport', 'settings'];

export function parseRoute(hash: string): RouteId {
  const cleaned = hash.replace(/^#\/?/, '').split(/[?#]/)[0] ?? '';
  return (ROUTES as readonly string[]).includes(cleaned) ? (cleaned as RouteId) : 'flights';
}

export function routeHref(route: RouteId): string {
  return `#/${route}`;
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
