import { base64UrlToUint8Array, type PushStatusResponse } from '../shared/push.ts';
import { getJson, postJson } from './api.ts';

export interface BrowserPushState {
  supported: boolean;
  permission: NotificationPermission | 'unsupported';
  configured: boolean;
  publicKey: string | null;
  activeSubscriptions: number;
  subscribed: boolean;
}

const EMPTY_STATUS: PushStatusResponse = { configured: false, publicKey: null, activeSubscriptions: 0 };

export const isPushSupported = (): boolean =>
  typeof window !== 'undefined' && 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;

export async function loadPushState(): Promise<BrowserPushState> {
  const status = await getJson<PushStatusResponse>('/api/push/status').catch(() => EMPTY_STATUS);
  if (!isPushSupported()) return { supported: false, permission: 'unsupported', ...status, subscribed: false };
  const permission = Notification.permission;
  const reg =
    permission === 'granted' && status.configured
      ? await navigator.serviceWorker.getRegistration('/').catch(() => undefined)
      : undefined;
  const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
  return { supported: true, permission, ...status, subscribed: sub !== null && status.activeSubscriptions > 0 };
}

export async function enablePush(publicKey: string): Promise<'subscribed' | 'denied' | 'dismissed'> {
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
  await postJson('/api/push/subscriptions', { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } });
  return 'subscribed';
}

export async function disablePush(): Promise<void> {
  const reg = isPushSupported() ? await navigator.serviceWorker.getRegistration('/') : undefined;
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  if (!sub) return;
  await postJson('/api/push/unsubscribe', { endpoint: sub.endpoint });
  await sub.unsubscribe().catch(() => false);
}
