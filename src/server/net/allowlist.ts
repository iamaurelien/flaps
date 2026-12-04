/** Every runtime outbound host. `test/network.test.ts` fails if docs/PROVIDERS.md and this list diverge. */
export const ALLOWED_HOSTS: ReadonlySet<string> = new Set(['api.adsb.lol', 'api.adsbdb.com', 'aviationweather.gov']);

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
