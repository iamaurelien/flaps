/// <reference lib="webworker" />
import { focusOrOpenFlightWindow, showDeclarativePushNotification } from './push.ts';
import { classifyRequest } from './routing.ts';

declare const __CACHE_VERSION__: string;
declare const __PRECACHE_URLS__: readonly string[];

const sw = self as unknown as ServiceWorkerGlobalScope;
const CACHE_PREFIX = 'flaps-shell-';
const CACHE_NAME = `${CACHE_PREFIX}${__CACHE_VERSION__}`;
const PRECACHE_URLS: readonly string[] = __PRECACHE_URLS__;
const PRECACHE_SET = new Set<string>(PRECACHE_URLS);

sw.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll([...PRECACHE_URLS])));
});

sw.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME).map((k) => caches.delete(k))),
      )
      .then(() => sw.clients.claim()),
  );
});

sw.addEventListener('message', (event) => {
  const data = event.data as { type?: string } | null;
  if (data?.type === 'SKIP_WAITING') {
    void sw.skipWaiting();
  }
});

sw.addEventListener('fetch', (event) => {
  const { request } = event;
  const strategy = classifyRequest(
    { url: request.url, method: request.method, mode: request.mode },
    sw.location.origin,
    PRECACHE_SET,
  );

  if (strategy === 'bypass') return;

  if (strategy === 'cache-first') {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        return fetch(request);
      }),
    );
    return;
  }

  event.respondWith(
    fetch(request).catch(async () => {
      const cache = await caches.open(CACHE_NAME);
      const fallback = await cache.match('/');
      if (fallback) return fallback;
      return new Response('Offline', {
        status: 503,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }),
  );
});

sw.addEventListener('push', (event) => {
  try {
    const shown = showDeclarativePushNotification(event.data?.json(), sw.location.origin, sw.registration);
    if (shown) event.waitUntil(shown);
  } catch {
    // Ignore malformed push payloads.
  }
});

sw.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const nav = (event.notification.data as { navigate?: unknown } | null)?.navigate;
  event.waitUntil(focusOrOpenFlightWindow(nav, sw.location.origin, sw.clients));
});
