import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/server/config.ts';
import { openDatabase, runMigrations } from '../src/server/db/sqlite.ts';
import { buildTestEnv, extractCookie, post } from './helpers.ts';

describe('healthz, security headers, and protected API', () => {
  it('returns 200 on /healthz without session and sets strict security headers', async () => {
    const { app } = buildTestEnv({ cookieSecure: true });
    const res = await app.request('/healthz');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true });
    expect(res.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect(res.headers.get('content-security-policy')).not.toContain('unsafe-inline');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('strict-transport-security')).toContain('max-age=');
  });

  it('returns 401 on /api/me and unknown /api/* without session', async () => {
    const { app } = buildTestEnv();
    expect((await app.request('/api/me')).status).toBe(401);
    expect((await app.request('/api/unknown')).status).toBe(401);
  });
});

describe('passkey registration, login, session revocation, and rate-limit', () => {
  it('enrolls with one-time CLI token, logs in, and rejects revoked session', async () => {
    const { app, store, advance } = buildTestEnv();

    // Missing or invalid setup token is rejected
    const badRes = await app.request(post('/api/auth/register/options', { token: 'invalid' }));
    expect(badRes.status).toBe(403);

    // Expired setup token is rejected
    const expired = store.issueSetupToken();
    advance(16 * 60_000);
    const expRes = await app.request(post('/api/auth/register/options', { token: expired.token }));
    expect(expRes.status).toBe(403);

    // Valid setup token enrolls owner passkey
    const { token } = store.issueSetupToken();
    const optRes = await app.request(post('/api/auth/register/options', { token, displayName: 'Test Pilot' }));
    expect(optRes.status).toBe(200);
    const { challengeId, options } = (await optRes.json()) as {
      challengeId: string;
      options: PublicKeyCredentialCreationOptionsJSON;
    };

    const verifyRes = await app.request(
      post('/api/auth/register/verify', {
        challengeId,
        response: { id: 'cred-1', challenge: options.challenge } as unknown as RegistrationResponseJSON,
      }),
    );
    expect(verifyRes.status).toBe(200);
    const setCookieHeader = verifyRes.headers.get('set-cookie') ?? '';
    expect(setCookieHeader).toContain('HttpOnly');
    expect(setCookieHeader).toContain('SameSite=Lax');
    const regCookie = extractCookie(verifyRes);

    // Authenticated /api/me succeeds
    const meRes = await app.request('/api/me', { headers: { cookie: regCookie } });
    expect(meRes.status).toBe(200);
    expect(await meRes.json()).toMatchObject({
      user: { displayName: 'Test Pilot' },
      credentialId: 'cred-1',
      provider: 'fake',
    });

    // Second registration is blocked (single-user)
    const secondReg = await app.request(post('/api/auth/register/options', { token }));
    expect(secondReg.status).toBe(409);

    // Logout revokes session -> old cookie returns 401
    const logoutRes = await app.request(post('/api/auth/logout', {}, regCookie));
    expect(logoutRes.status).toBe(200);
    const afterLogout = await app.request('/api/me', { headers: { cookie: regCookie } });
    expect(afterLogout.status).toBe(401);

    // Login with registered passkey creates a new valid session
    const loginOptRes = await app.request(post('/api/auth/login/options', {}));
    expect(loginOptRes.status).toBe(200);
    const loginData = (await loginOptRes.json()) as {
      challengeId: string;
      options: PublicKeyCredentialRequestOptionsJSON;
    };
    const loginVerifyRes = await app.request(
      post('/api/auth/login/verify', {
        challengeId: loginData.challengeId,
        response: { id: 'cred-1', challenge: loginData.options.challenge } as unknown as AuthenticationResponseJSON,
      }),
    );
    expect(loginVerifyRes.status).toBe(200);
    const loginCookie = extractCookie(loginVerifyRes);
    const meAfterLogin = await app.request('/api/me', { headers: { cookie: loginCookie } });
    expect(meAfterLogin.status).toBe(200);
    expect(store.getPasskey('cred-1')?.counter).toBe(1);
  });

  it('rate-limits /api/auth/*', async () => {
    const { app } = buildTestEnv({ authRateLimitMax: 2 });
    expect((await app.request('/api/auth/status')).status).toBe(200);
    expect((await app.request('/api/auth/status')).status).toBe(200);
    expect((await app.request('/api/auth/status')).status).toBe(429);
  });
});

describe('migrations and config validation', () => {
  it('replays SQL migrations without error', () => {
    const db = openDatabase(':memory:');
    expect(runMigrations(db)).toEqual([]);
    db.close();
  });

  it('refuses 0.0.0.0 without ALLOW_PUBLIC_BIND=1 and allows it when set', () => {
    expect(() => loadConfig({ HOST: '0.0.0.0' })).toThrow(ConfigError);
    expect(() => loadConfig({ HOST: '203.0.113.10' })).toThrow(ConfigError);
    const cfg = loadConfig({ HOST: '0.0.0.0', ALLOW_PUBLIC_BIND: '1' });
    expect(cfg.host).toBe('0.0.0.0');
    expect(cfg.allowPublicBind).toBe(true);
  });
});
