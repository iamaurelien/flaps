import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api.ts';
import { loadPushState, syncPushLocale } from './push.ts';

afterEach(() => vi.unstubAllGlobals());

describe('loadPushState', () => {
  it('distinguishes server errors (401/500) from unconfigured VAPID state', async () => {
    const authErr = await loadPushState(async () => {
      throw new ApiError(401, 'unauthorized');
    });
    expect(authErr.error).toBe(true);
    expect(authErr.configured).toBe(false);

    const serverErr = await loadPushState(async () => {
      throw new ApiError(500, 'internal_error');
    });
    expect(serverErr.error).toBe(true);

    const unconfigured = await loadPushState(async () => ({
      configured: false,
      publicKey: null,
      activeSubscriptions: 0,
    }));
    expect(unconfigured.error).toBe(false);
    expect(unconfigured.configured).toBe(false);
  });
});

describe('syncPushLocale', () => {
  it('re-upserts an active browser subscription with the new locale without prompting', async () => {
    const sent: unknown[] = [];
    vi.stubGlobal('window', { Notification: {}, serviceWorker: {}, PushManager: {} });
    vi.stubGlobal('Notification', { permission: 'granted' });
    vi.stubGlobal('navigator', {
      serviceWorker: {
        getRegistration: async () => ({
          pushManager: {
            getSubscription: async () => ({
              toJSON: () => ({
                endpoint: 'https://web.push.apple.com/device-1',
                keys: { p256dh: 'pub-key', auth: 'auth-sec' },
              }),
            }),
          },
        }),
      },
    });

    const synced = await syncPushLocale('es', async (body) => {
      sent.push(body);
    });
    expect(synced).toBe(true);
    expect(sent).toEqual([
      { endpoint: 'https://web.push.apple.com/device-1', keys: { p256dh: 'pub-key', auth: 'auth-sec' }, locale: 'es' },
    ]);
  });

  it('is a no-op when push is unsupported or no subscription is active', async () => {
    const send = vi.fn();
    expect(await syncPushLocale('es', send)).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });
});
