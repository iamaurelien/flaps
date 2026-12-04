import { type Context, Hono } from 'hono';
import type { Locale } from '../../shared/i18n/index.ts';
import type { PushStatusResponse } from '../../shared/push.ts';
import { isUuid } from '../../shared/validate.ts';
import type { AppEnv } from '../http/middleware.ts';
import { isAllowedPushEndpoint } from '../net/allowlist.ts';
import type { PushService } from './service.ts';
import { isValidAuthSecret, isValidP256PublicKey } from './vapid.ts';

const readObj = async (c: Context<AppEnv>): Promise<Record<string, unknown> | null> => {
  try {
    const b: unknown = await c.req.json();
    return typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

export function pushRoutes({ push }: { push?: PushService }): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  routes.get('/push/status', (c) =>
    c.json({
      configured: push?.isConfigured() ?? false,
      publicKey: push?.publicKey() ?? null,
      activeSubscriptions: push?.store.countActive() ?? 0,
    } satisfies PushStatusResponse),
  );

  routes.post('/push/subscriptions', async (c) => {
    if (!push?.isConfigured()) return c.json({ error: 'push_unconfigured' }, 503);
    const body = await readObj(c);
    if (!body) return c.json({ error: 'invalid_input', fields: { body: 'invalid' } }, 400);
    const endpoint = typeof body.endpoint === 'string' ? body.endpoint.trim() : '';
    const keys = typeof body.keys === 'object' && body.keys !== null ? (body.keys as Record<string, unknown>) : null;
    const p256dh = typeof keys?.p256dh === 'string' ? keys.p256dh.trim() : '';
    const auth = typeof keys?.auth === 'string' ? keys.auth.trim() : '';
    const rawLocale = body.locale;
    const locale: Locale | undefined =
      rawLocale === undefined ? undefined : rawLocale === 'fr' || rawLocale === 'es' ? rawLocale : undefined;
    const fields: Record<string, string> = {};
    if (!isAllowedPushEndpoint(endpoint)) fields.endpoint = 'invalid';
    if (!isValidP256PublicKey(p256dh)) fields.p256dh = 'invalid';
    if (!isValidAuthSecret(auth)) fields.auth = 'invalid';
    if (rawLocale !== undefined && locale === undefined) fields.locale = 'invalid';
    if (Object.keys(fields).length > 0) return c.json({ error: 'invalid_input', fields }, 400);
    const rec = push.store.upsertSubscription({ endpoint, p256dh, auth, ...(locale ? { locale } : {}) });
    return c.json({ id: rec.id, createdAt: rec.createdAt }, 201);
  });

  routes.post('/push/unsubscribe', async (c) => {
    if (!push) return c.json({ revoked: false }, 200);
    const body = await readObj(c);
    const endpoint = typeof body?.endpoint === 'string' ? body.endpoint.trim() : '';
    if (!endpoint || endpoint.length > 2048)
      return c.json({ error: 'invalid_input', fields: { endpoint: 'invalid' } }, 400);
    return c.json({ revoked: push.store.revokeByEndpoint(endpoint) }, 200);
  });

  routes.delete('/push/subscriptions/:id', (c) => {
    const id = c.req.param('id');
    return push && isUuid(id) && push.store.revokeById(id) ? c.body(null, 204) : c.json({ error: 'not_found' }, 404);
  });

  return routes;
}
