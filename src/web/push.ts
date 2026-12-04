import type { Locale } from '../shared/i18n/index.ts';
import { base64UrlToUint8Array, type PushStatusResponse } from '../shared/push.ts';
import { getJson, postJson } from './api.ts';
import { getActiveLocale } from './locale.ts';

export interface BrowserPushState {
  supported: boolean;
  permission: NotificationPermission | 'unsupported';
  configured: boolean;
  publicKey: string | null;
  activeSubscriptions: number;
  subscribed: boolean;
  error: boolean;
}

const EMPTY_STATUS: PushStatusResponse = { configured: false, publicKey: null, activeSubscriptions: 0 };

export const isPushSupported = (): boolean =>
  typeof window !== 'undefined' && 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;

export async function loadPushState(
  fetchStatus: () => Promise<PushStatusResponse> = () => getJson<PushStatusResponse>('/api/push/status'),
): Promise<BrowserPushState> {
  const supported = isPushSupported();
  const permission: NotificationPermission | 'unsupported' = supported ? Notification.permission : 'unsupported';
  let status: PushStatusResponse;
  try {
    status = await fetchStatus();
  } catch {
    return { supported, permission, ...EMPTY_STATUS, subscribed: false, error: true };
  }
  if (!supported) return { supported: false, permission: 'unsupported', ...status, subscribed: false, error: false };
  const reg =
    permission === 'granted' && status.configured
      ? await navigator.serviceWorker.getRegistration('/').catch(() => undefined)
      : undefined;
  const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
  return {
    supported: true,
    permission,
    ...status,
    subscribed: sub !== null && status.activeSubscriptions > 0,
    error: false,
  };
}

export async function enablePush(
  publicKey: string,
  locale: Locale = getActiveLocale(),
): Promise<'subscribed' | 'denied' | 'dismissed'> {
  if (!isPushSupported() || Notification.permission === 'denied') return 'denied';
  if (Notification.permission === 'default') {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return perm === 'denied' ? 'denied' : 'dismissed';
  }
  const reg =
    (await navigator.serviceWorker.getRegistration('/')) ??
    (await navigator.serviceWorker.register('/sw.js', { scope: '/' }));
  const active = reg.active ? reg : await navigator.serviceWorker.ready;
  let sub = await active.pushManager.getSubscription();
  if (!sub) {
    const key = base64UrlToUint8Array(publicKey);
    if (!key) throw new Error('invalid_vapid_public_key');
    sub = await active.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  }
  const { endpoint, keys } = sub.toJSON();
  if (!endpoint || !keys?.p256dh || !keys.auth) throw new Error('invalid_push_subscription');
  await postJson('/api/push/subscriptions', { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth }, locale });
  return 'subscribed';
}

/** Silently re-upserts an existing browser push subscription with the new UI locale (no permission prompt). */
export async function syncPushLocale(
  locale: Locale,
  send: (body: { endpoint: string; keys: { p256dh: string; auth: string }; locale: Locale }) => Promise<unknown> = (
    body,
  ) => postJson('/api/push/subscriptions', body),
): Promise<boolean> {
  if (!isPushSupported() || Notification.permission !== 'granted') return false;
  const reg = await navigator.serviceWorker.getRegistration('/').catch(() => undefined);
  const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
  if (!sub) return false;
  const { endpoint, keys } = sub.toJSON();
  if (!endpoint || !keys?.p256dh || !keys.auth) return false;
  await send({ endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth }, locale }).catch(() => undefined);
  return true;
}

export async function disablePush(): Promise<void> {
  const reg = isPushSupported() ? await navigator.serviceWorker.getRegistration('/') : undefined;
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  if (!sub) return;
  await postJson('/api/push/unsubscribe', { endpoint: sub.endpoint });
  await sub.unsubscribe().catch(() => false);
}
