import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import type { MeResponse } from '../shared/types.ts';
import { authRoutes, requireSession } from './auth/routes.ts';
import type { AuthStore } from './auth/store.ts';
import type { WebAuthnService } from './auth/webauthn.ts';
import type { Config } from './config.ts';
import {
  type AppEnv,
  clientIp,
  mountStatic,
  noStore,
  rateLimit,
  requestLogger,
  requireJsonOrigin,
  securityHeaders,
} from './http/middleware.ts';
import type { Logger } from './logger.ts';

const APP_VERSION = (() => {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
      version?: string;
    };
    return pkg.version ?? '0.1.0';
  } catch {
    return '0.1.0';
  }
})();

export interface AppDeps {
  config: Config;
  logger: Logger;
  store: AuthStore;
  webauthn: WebAuthnService;
  serveStatic: boolean;
  now?: () => number;
  authRateLimitMax?: number;
}

export function createApp(deps: AppDeps): Hono<AppEnv> {
  const { config, logger, store, webauthn } = deps;
  const now = deps.now ?? Date.now;
  const app = new Hono<AppEnv>();

  app.use('*', securityHeaders({ hsts: config.cookieSecure }));
  app.use('*', clientIp(config.trustedProxies));
  app.use('*', requestLogger(logger));

  app.get('/healthz', (c) => c.json({ ok: true, version: APP_VERSION }));

  app.use('/api/*', noStore());
  app.use('/api/auth/*', rateLimit({ name: 'auth', windowMs: 5 * 60_000, max: deps.authRateLimitMax ?? 20, now }));
  app.on('POST', '/api/auth/*', requireJsonOrigin(config.origin));
  app.route('/api/auth', authRoutes({ config, store, webauthn, now }));

  const protectedApi = new Hono<AppEnv>();
  protectedApi.use('*', requireSession(store, config.cookieSecure));
  protectedApi.get('/me', (c) => {
    const session = c.get('session');
    if (!session) return c.json({ error: 'unauthorized' }, 401);
    const body: MeResponse = {
      user: { id: session.userId, displayName: session.displayName },
      credentialId: session.credentialId,
      provider: config.provider,
    };
    return c.json(body);
  });
  protectedApi.all('*', (c) => c.json({ error: 'not_found' }, 404));
  app.route('/api', protectedApi);

  if (deps.serveStatic) mountStatic(app, config.staticDir);

  app.notFound((c) => c.json({ error: 'not_found' }, 404));
  app.onError((err, c) => {
    logger.error('unhandled_error', { path: c.req.path, message: err.message });
    return c.json({ error: 'internal_error' }, 500);
  });

  return app;
}
