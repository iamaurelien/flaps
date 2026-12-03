import { describe, expect, it } from 'vitest';
import { classifyRequest, isApiPath } from './routing.ts';

const ORIGIN = 'https://example.com';
const PRECACHE = new Set([
  '/',
  '/manifest.webmanifest',
  '/assets/index-abc123.js',
  '/assets/index-abc123.css',
  '/icons/icon-192.png',
]);

describe('SW request routing', () => {
  it('identifies /api and /healthz as API paths', () => {
    expect(isApiPath('/api')).toBe(true);
    expect(isApiPath('/api/me')).toBe(true);
    expect(isApiPath('/api/auth/status')).toBe(true);
    expect(isApiPath('/healthz')).toBe(true);
    expect(isApiPath('/apiary')).toBe(false);
    expect(isApiPath('/')).toBe(false);
  });

  it('always bypasses /api/* and /healthz regardless of mode', () => {
    for (const path of ['/api', '/api/me', '/api/auth/login/options', '/healthz']) {
      expect(classifyRequest({ url: `${ORIGIN}${path}`, method: 'GET', mode: 'cors' }, ORIGIN, PRECACHE)).toBe(
        'bypass',
      );
      expect(classifyRequest({ url: `${ORIGIN}${path}`, method: 'GET', mode: 'navigate' }, ORIGIN, PRECACHE)).toBe(
        'bypass',
      );
    }
  });

  it('bypasses non-GET and cross-origin requests', () => {
    expect(
      classifyRequest({ url: `${ORIGIN}/assets/index-abc123.js`, method: 'POST', mode: 'cors' }, ORIGIN, PRECACHE),
    ).toBe('bypass');
    expect(
      classifyRequest(
        { url: 'https://cdn.example.net/assets/index-abc123.js', method: 'GET', mode: 'cors' },
        ORIGIN,
        PRECACHE,
      ),
    ).toBe('bypass');
    expect(
      classifyRequest(
        { url: 'https://tiles.openfreemap.org/planet/20260101_001001_pt/1/1/0.pbf', method: 'GET', mode: 'cors' },
        ORIGIN,
        PRECACHE,
      ),
    ).toBe('bypass');
    expect(
      classifyRequest({ url: 'https://tiles.openfreemap.org/planet', method: 'GET', mode: 'cors' }, ORIGIN, PRECACHE),
    ).toBe('bypass');
    expect(classifyRequest({ url: 'not-a-url', method: 'GET', mode: 'cors' }, ORIGIN, PRECACHE)).toBe('bypass');
  });

  it('uses network-first for navigation requests', () => {
    expect(classifyRequest({ url: `${ORIGIN}/`, method: 'GET', mode: 'navigate' }, ORIGIN, PRECACHE)).toBe(
      'network-first',
    );
    expect(classifyRequest({ url: `${ORIGIN}/#/flights`, method: 'GET', mode: 'navigate' }, ORIGIN, PRECACHE)).toBe(
      'network-first',
    );
  });

  it('uses cache-first for precached shell assets and icons', () => {
    expect(
      classifyRequest({ url: `${ORIGIN}/assets/index-abc123.js`, method: 'GET', mode: 'no-cors' }, ORIGIN, PRECACHE),
    ).toBe('cache-first');
    expect(
      classifyRequest({ url: `${ORIGIN}/manifest.webmanifest`, method: 'GET', mode: 'cors' }, ORIGIN, PRECACHE),
    ).toBe('cache-first');
    expect(
      classifyRequest({ url: `${ORIGIN}/icons/icon-192.png`, method: 'GET', mode: 'no-cors' }, ORIGIN, PRECACHE),
    ).toBe('cache-first');
  });

  it('bypasses unknown same-origin non-navigation paths', () => {
    expect(classifyRequest({ url: `${ORIGIN}/unknown.txt`, method: 'GET', mode: 'cors' }, ORIGIN, PRECACHE)).toBe(
      'bypass',
    );
  });
});
