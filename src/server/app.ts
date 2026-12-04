import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { MeResponse } from '../shared/types.ts';
import type { AirportIndex } from './airports.ts';
import { authRoutes, requireSession } from './auth/routes.ts';
import type { AuthStore } from './auth/store.ts';
import type { WebAuthnService } from './auth/webauthn.ts';
import type { Config } from './config.ts';
import type { FlightRepo } from './flights/repo.ts';
import { flightRoutes } from './flights/routes.ts';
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
import type { FlightLookup } from './lookup/types.ts';
import { passportRoutes } from './passport/routes.ts';
import { pushRoutes } from './push/routes.ts';
import type { PushService } from './push/service.ts';
import { APP_VERSION } from './version.ts';
import { weatherRoutes } from './weather/routes.ts';
import type { WeatherService } from './weather/types.ts';

export interface AppDeps {
  config: Config;
  logger: Logger;
  store: AuthStore;
  webauthn: WebAuthnService;
  repo: FlightRepo;
  airports: AirportIndex;
  lookup: FlightLookup;
  weather: WeatherService;
  push?: PushService;
  serveStatic: boolean;
  now?: () => number;
  authRateLimitMax?: number;
  lookupRateLimitMax?: number;
}

export function createApp(deps: AppDeps): Hono<AppEnv> {
  const { config, logger, store, webauthn, repo, airports, lookup } = deps;
  const now = deps.now ?? Date.now;
  const app = new Hono<AppEnv>();

  app.use('*', securityHeaders({ hsts: config.cookieSecure }));
  app.use('*', clientIp(config.trustedProxies));
  app.use('*', requestLogger(logger));

  app.get('/healthz', (c) => c.json({ ok: true, version: APP_VERSION }));

  app.use('/api/*', noStore());
  app.on('POST', '/api/*', requireJsonOrigin(config.origin));
  app.on('DELETE', '/api/*', requireJsonOrigin(config.origin, { json: false }));
  app.use('/api/*', bodyLimit({ maxSize: 8192, onError: (c) => c.json({ error: 'payload_too_large' }, 413) }));
  app.use('/api/auth/*', rateLimit({ name: 'auth', windowMs: 5 * 60_000, max: deps.authRateLimitMax ?? 20, now }));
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
  protectedApi.route(
    '/',
    flightRoutes({
      repo,
      airports,
      lookup,
      now,
      ...(deps.lookupRateLimitMax !== undefined ? { lookupRateLimitMax: deps.lookupRateLimitMax } : {}),
    }),
  );
  protectedApi.route('/', weatherRoutes({ airports, weather: deps.weather, now }));
  protectedApi.route('/', pushRoutes({ ...(deps.push ? { push: deps.push } : {}) }));
  protectedApi.route('/', passportRoutes({ repo, now }));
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
