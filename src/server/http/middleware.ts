import { BlockList, isIP } from 'node:net';
import { resolve } from 'node:path';
import { getConnInfo } from '@hono/node-server/conninfo';
import { serveStatic } from '@hono/node-server/serve-static';
import type { Hono, MiddlewareHandler } from 'hono';
import type { AuthSession } from '../auth/store.ts';
import { normalizeIp } from '../config.ts';
import type { Logger } from '../logger.ts';

export interface AppEnv {
  Variables: {
    clientIp: string;
    session?: AuthSession;
  };
}

export function contentSecurityPolicy(): string {
  return [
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
  ].join('; ');
}

export function securityHeaders(options: { hsts: boolean }): MiddlewareHandler<AppEnv> {
  const csp = contentSecurityPolicy();
  return async (c, next) => {
    await next();
    c.header('Content-Security-Policy', csp);
    c.header('X-Frame-Options', 'DENY');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('Cross-Origin-Opener-Policy', 'same-origin');
    c.header('Cross-Origin-Resource-Policy', 'same-origin');
    // camera=(self): boarding-pass scan (J6) uses getUserMedia on the same origin; nothing else is allowed.
    c.header('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(), payment=(), usb=()');
    if (options.hsts) c.header('Strict-Transport-Security', 'max-age=31536000');
  };
}

export function noStore(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store');
  };
}

function buildBlockList(entries: readonly string[]): BlockList {
  const list = new BlockList();
  for (const raw of entries) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const slash = trimmed.indexOf('/');
    if (slash === -1) {
      const ip = normalizeIp(trimmed);
      const kind = isIP(ip);
      if (kind === 4) list.addAddress(ip, 'ipv4');
      else if (kind === 6) list.addAddress(ip, 'ipv6');
    } else {
      const net = normalizeIp(trimmed.slice(0, slash));
      const prefix = Number(trimmed.slice(slash + 1));
      const kind = isIP(net);
      if (kind === 4 && Number.isInteger(prefix) && prefix >= 0 && prefix <= 32) {
        list.addSubnet(net, prefix, 'ipv4');
      } else if (kind === 6 && Number.isInteger(prefix) && prefix >= 0 && prefix <= 128) {
        list.addSubnet(net, prefix, 'ipv6');
      }
    }
  }
  return list;
}

export function clientIp(trusted: readonly string[]): MiddlewareHandler<AppEnv> {
  const list = buildBlockList(trusted);
  return async (c, next) => {
    let peer = 'unknown';
    try {
      const info = getConnInfo(c);
      if (info?.remote?.address) peer = normalizeIp(info.remote.address);
    } catch {
      // app.request() in tests has no socket
    }
    let resolved = peer;
    const kind = isIP(peer);
    if (kind !== 0 && list.check(peer, kind === 4 ? 'ipv4' : 'ipv6')) {
      const xff = c.req.header('x-forwarded-for');
      if (xff) {
        const parts = xff
          .split(',')
          .map((p) => normalizeIp(p))
          .filter((p) => isIP(p) !== 0);
        for (let i = parts.length - 1; i >= 0; i -= 1) {
          const cand = parts[i];
          if (!cand) continue;
          const ck = isIP(cand);
          if (!list.check(cand, ck === 4 ? 'ipv4' : 'ipv6')) {
            resolved = cand;
            break;
          }
        }
      }
    }
    c.set('clientIp', resolved);
    await next();
  };
}

export function rateLimit(options: {
  name: string;
  windowMs: number;
  max: number;
  now?: () => number;
}): MiddlewareHandler<AppEnv> {
  const nowFn = options.now ?? Date.now;
  const buckets = new Map<string, { count: number; resetAt: number }>();
  let lastSweep = nowFn();

  return async (c, next) => {
    const now = nowFn();
    if (now - lastSweep >= options.windowMs) {
      for (const [k, b] of buckets) {
        if (b.resetAt <= now) buckets.delete(k);
      }
      lastSweep = now;
    }
    const key = `${options.name}:${c.get('clientIp') ?? 'unknown'}`;
    const bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
    } else if (bucket.count >= options.max) {
      c.header('Retry-After', String(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))));
      return c.json({ error: 'rate_limited' }, 429);
    } else {
      bucket.count += 1;
    }
    await next();
  };
}

export function requireJsonOrigin(expectedOrigin: string, options: { json?: boolean } = {}): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (c.req.header('origin') !== expectedOrigin) {
      return c.json({ error: 'forbidden_origin' }, 403);
    }
    const ct = c.req.header('content-type') ?? '';
    if ((options.json ?? true) && !ct.toLowerCase().startsWith('application/json')) {
      return c.json({ error: 'unsupported_media_type' }, 415);
    }
    await next();
  };
}

export function requestLogger(logger: Logger): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const start = Date.now();
    await next();
    logger.info('http', {
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      ms: Date.now() - start,
    });
  };
}

export function mountStatic(app: Hono<AppEnv>, staticDir: string): void {
  const root = resolve(staticDir);
  const assets = serveStatic({ root });
  const index = serveStatic({ root, path: 'index.html' });
  const sw = serveStatic({ root, path: 'sw.js' });
  const manifest = serveStatic({ root, path: 'manifest.webmanifest' });

  app.get('/assets/*', async (c, next) => {
    const res = await assets(c, next);
    if (res?.ok) res.headers.set('Cache-Control', 'public, max-age=31536000, immutable');
    return res;
  });

  app.get('/sw.js', async (c, next) => {
    const res = await sw(c, next);
    if (res?.ok) {
      res.headers.set('Cache-Control', 'no-cache');
      res.headers.set('Content-Type', 'text/javascript; charset=utf-8');
    }
    return res;
  });

  app.get('/manifest.webmanifest', async (c, next) => {
    const res = await manifest(c, next);
    if (res?.ok) {
      res.headers.set('Cache-Control', 'public, max-age=300');
      res.headers.set('Content-Type', 'application/manifest+json; charset=utf-8');
    }
    return res;
  });

  app.get('/icons/*', async (c, next) => {
    const res = await assets(c, next);
    if (res?.ok) res.headers.set('Cache-Control', 'public, max-age=86400');
    return res;
  });

  for (const route of ['/', '/index.html']) {
    app.get(route, async (c, next) => {
      const res = await index(c, next);
      if (res?.ok) res.headers.set('Cache-Control', 'no-cache');
      return res;
    });
  }
}
