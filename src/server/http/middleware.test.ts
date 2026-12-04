import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type AppEnv, contentSecurityPolicy, mountStatic, securityHeaders } from './middleware.ts';

describe('HTTP middleware PWA headers & CSP', () => {
  let tmpDir: string;
  let app: Hono<AppEnv>;

  beforeAll(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'flaps-static-'));
    mkdirSync(join(tmpDir, 'assets'), { recursive: true });
    mkdirSync(join(tmpDir, 'icons'), { recursive: true });
    writeFileSync(join(tmpDir, 'index.html'), '<!doctype html><title>Flaps</title>');
    writeFileSync(join(tmpDir, 'sw.js'), 'self.addEventListener("install",()=>{});');
    writeFileSync(join(tmpDir, 'manifest.webmanifest'), '{"name":"Flaps"}');
    writeFileSync(join(tmpDir, 'assets', 'app-abc.js'), 'console.log(1);');
    writeFileSync(join(tmpDir, 'icons', 'icon-192.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    app = new Hono<AppEnv>();
    app.use('*', securityHeaders({ hsts: false }));
    mountStatic(app, tmpDir);
  });

  afterAll(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('matches the exact strict CSP without blob, wildcard or unsafe directives', () => {
    const csp = contentSecurityPolicy();
    expect(csp).toBe(
      [
        "default-src 'none'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self' data:",
        "font-src 'self'",
        "connect-src 'self' https://tiles.openfreemap.org/planet https://tiles.openfreemap.org/planet/",
        "worker-src 'self'",
        "manifest-src 'self'",
        "base-uri 'none'",
        "form-action 'self'",
        "frame-ancestors 'none'",
      ].join('; '),
    );
    expect(csp).not.toContain('blob:');
    expect(csp).not.toContain('*');
    expect(csp).not.toContain('unsafe');
  });

  it('allows the camera for the boarding-pass scan on this origin only', async () => {
    const res = await app.request('/');
    expect(res.headers.get('permissions-policy')).toBe(
      'camera=(self), microphone=(), geolocation=(), payment=(), usb=()',
    );
  });

  it('serves /sw.js with Cache-Control: no-cache', async () => {
    const res = await app.request('/sw.js');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-cache');
    expect(res.headers.get('content-type')).toContain('text/javascript');
    expect(res.headers.get('content-security-policy')).toContain("worker-src 'self'");
  });

  it('serves /manifest.webmanifest with short cache and manifest MIME type', async () => {
    const res = await app.request('/manifest.webmanifest');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, max-age=300');
    expect(res.headers.get('content-type')).toContain('application/manifest+json');
  });

  it('serves /assets/* as immutable and /icons/* with 1-day cache', async () => {
    const assetRes = await app.request('/assets/app-abc.js');
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');

    const iconRes = await app.request('/icons/icon-192.png');
    expect(iconRes.status).toBe(200);
    expect(iconRes.headers.get('cache-control')).toBe('public, max-age=86400');
  });

  it('serves / with Cache-Control: no-cache', async () => {
    const res = await app.request('/');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-cache');
  });
});
