/** Allowed browser Web Push service hosts (prevents SSRF via arbitrary subscription endpoints). */
export const PUSH_ALLOWED_HOSTS: ReadonlySet<string> = new Set([
  'web.push.apple.com',
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
]);

/** Every runtime outbound host. `test/network.test.ts` fails if docs/PROVIDERS.md and this list diverge. */
export const ALLOWED_HOSTS: ReadonlySet<string> = new Set([
  'api.adsb.lol',
  'api.adsbdb.com',
  'aviationweather.gov',
  ...PUSH_ALLOWED_HOSTS,
]);

export function isAllowedPushEndpoint(raw: string): boolean {
  if (!raw || raw.length > 2048) return false;
  try {
    const u = new URL(raw);
    return (
      u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      u.pathname.length > 1 &&
      PUSH_ALLOWED_HOSTS.has(u.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

export class NetworkAllowlistError extends Error {
  override name = 'NetworkAllowlistError';
}

/** The only way the server calls the network; requires https: and an allowlisted host, and forbids redirects. */
export async function safeFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:') throw new NetworkAllowlistError(`blocked outbound protocol: ${parsed.protocol}`);
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_HOSTS.has(host)) throw new NetworkAllowlistError(`blocked outbound host: ${host}`);
  return fetch(url, { ...init, redirect: 'error' });
}
