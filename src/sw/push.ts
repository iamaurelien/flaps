import { parseDeclarativePushPayload, resolveSameOriginNavigateUrl } from '../shared/push.ts';

type NotifHost = { showNotification(title: string, options?: Record<string, unknown>): Promise<void> };
type WindowClientLike = { url: string; focus?: () => Promise<unknown>; navigate?: (url: string) => Promise<unknown> };
type ClientsHost = {
  matchAll(options?: { type?: 'window'; includeUncontrolled?: boolean }): Promise<readonly WindowClientLike[]>;
  openWindow(url: string): Promise<unknown>;
};

export function showDeclarativePushNotification(raw: unknown, origin: string, reg: NotifHost): Promise<void> | null {
  const parsed = parseDeclarativePushPayload(raw, origin);
  if (!parsed) return null;
  const { title, body, navigate, lang, tag, icon } = parsed.notification;
  return reg.showNotification(title, { body, lang, tag, icon, data: { navigate } });
}

export async function focusOrOpenFlightWindow(rawNav: unknown, origin: string, clients: ClientsHost): Promise<unknown> {
  const targetUrl = resolveSameOriginNavigateUrl(rawNav, origin);
  const allowedOrigin = new URL(origin).origin;
  for (const client of await clients.matchAll({ type: 'window', includeUncontrolled: true })) {
    try {
      if (new URL(client.url).origin !== allowedOrigin) continue;
    } catch {
      continue;
    }
    if (typeof client.navigate === 'function' && client.url !== targetUrl) {
      await client.navigate(targetUrl).catch(() => undefined);
    }
    if (typeof client.focus === 'function') return client.focus();
  }
  return clients.openWindow(targetUrl);
}
