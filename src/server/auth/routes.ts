import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { Hono, type MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { AuthStatus } from '../../shared/types.ts';
import type { Config } from '../config.ts';
import type { AppEnv } from '../http/middleware.ts';
import { type AuthStore, randomToken, sha256Hex } from './store.ts';
import type { WebAuthnService } from './webauthn.ts';

export function sessionCookieName(secure: boolean): string {
  return secure ? '__Host-flaps_sid' : 'flaps_sid';
}

export function requireSession(store: AuthStore, cookieSecure: boolean): MiddlewareHandler<AppEnv> {
  const name = sessionCookieName(cookieSecure);
  return async (c, next) => {
    const session = store.resolveSession(getCookie(c, name));
    if (!session) return c.json({ error: 'unauthorized' }, 401);
    c.set('session', session);
    await next();
  };
}

export function authRoutes(deps: {
  config: Config;
  store: AuthStore;
  webauthn: WebAuthnService;
  now: () => number;
}): Hono<AppEnv> {
  const { config, store, webauthn, now } = deps;
  const cookieName = sessionCookieName(config.cookieSecure);
  const routes = new Hono<AppEnv>();

  const setSessionCookie = (c: Parameters<typeof setCookie>[0], value: string) => {
    setCookie(c, cookieName, value, {
      httpOnly: true,
      secure: config.cookieSecure,
      sameSite: 'Lax',
      path: '/',
      maxAge: config.sessionTtlDays * 86_400,
    });
  };

  routes.get('/status', (c) => {
    const initialized = store.countUsers() > 0;
    const authenticated = store.resolveSession(getCookie(c, cookieName)) !== null;
    const body: AuthStatus = { initialized, authenticated };
    return c.json(body);
  });

  routes.post('/register/options', async (c) => {
    if (store.countUsers() > 0) return c.json({ error: 'already_initialized' }, 409);
    const body = (await c.req.json().catch(() => null)) as { token?: unknown; displayName?: unknown } | null;
    const token = typeof body?.token === 'string' ? body.token.trim() : '';
    if (!token || !store.isSetupTokenValid(token)) {
      return c.json({ error: 'invalid_setup_token' }, 403);
    }
    const displayName =
      typeof body?.displayName === 'string' && body.displayName.trim() ? body.displayName.trim().slice(0, 64) : 'Owner';
    const user = { id: randomToken(16), displayName, createdAt: now() };
    const options = await webauthn.registrationOptions(user, []);
    const challengeId = store.storeChallenge({
      challenge: options.challenge,
      kind: 'registration',
      user,
      setupTokenHash: sha256Hex(token),
    });
    return c.json({ challengeId, options });
  });

  routes.post('/register/verify', async (c) => {
    if (store.countUsers() > 0) return c.json({ error: 'already_initialized' }, 409);
    const body = (await c.req.json().catch(() => null)) as {
      challengeId?: unknown;
      response?: RegistrationResponseJSON;
    } | null;
    if (typeof body?.challengeId !== 'string' || !body.response) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    const pending = store.consumeChallenge(body.challengeId, 'registration');
    if (!pending?.user || !pending.setupTokenHash) {
      return c.json({ error: 'invalid_challenge' }, 400);
    }
    const verified = await webauthn.verifyRegistration(body.response, pending.challenge);
    if (!verified) return c.json({ error: 'verification_failed' }, 400);

    const saved = store.completeInitialRegistration(pending.setupTokenHash, pending.user, verified);
    if (!saved) return c.json({ error: 'invalid_setup_token' }, 403);

    const { cookieValue } = store.createSession(pending.user.id, verified.id, config.sessionTtlDays);
    setSessionCookie(c, cookieValue);
    return c.json({ ok: true, user: { id: pending.user.id, displayName: pending.user.displayName } });
  });

  routes.post('/login/options', async (c) => {
    if (store.countUsers() === 0) return c.json({ error: 'not_initialized' }, 409);
    const options = await webauthn.authenticationOptions();
    const challengeId = store.storeChallenge({ challenge: options.challenge, kind: 'authentication' });
    return c.json({ challengeId, options });
  });

  routes.post('/login/verify', async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      challengeId?: unknown;
      response?: AuthenticationResponseJSON;
    } | null;
    if (typeof body?.challengeId !== 'string' || !body.response?.id) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    const pending = store.consumeChallenge(body.challengeId, 'authentication');
    if (!pending) return c.json({ error: 'invalid_challenge' }, 400);

    const passkey = store.getPasskey(body.response.id);
    if (!passkey) return c.json({ error: 'verification_failed' }, 401);

    const verified = await webauthn.verifyAuthentication(body.response, pending.challenge, passkey);
    if (!verified) return c.json({ error: 'verification_failed' }, 401);

    store.updatePasskeyUsage(passkey.id, verified.newCounter);
    const { cookieValue } = store.createSession(passkey.userId, passkey.id, config.sessionTtlDays);
    setSessionCookie(c, cookieValue);
    return c.json({ ok: true });
  });

  routes.post('/logout', (c) => {
    store.revokeSession(getCookie(c, cookieName));
    deleteCookie(c, cookieName, { path: '/', secure: config.cookieSecure });
    return c.json({ ok: true });
  });

  return routes;
}
