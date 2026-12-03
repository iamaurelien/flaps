import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { contentSecurityPolicy } from '../src/server/http/middleware.ts';
import { ALLOWED_HOSTS, NetworkAllowlistError, safeFetch } from '../src/server/net/allowlist.ts';

afterEach(() => vi.unstubAllGlobals());

describe('network allowlist', () => {
  it('matches the server allowlist documented in docs/PROVIDERS.md', () => {
    const doc = readFileSync(new URL('../docs/PROVIDERS.md', import.meta.url), 'utf8');
    const section = doc.split('## Server allowlist')[1]?.split('\n## ')[0] ?? '';
    const hosts = [...section.matchAll(/`([a-z0-9.-]+\.[a-z]{2,})`/g)].map((m) => m[1] ?? '');
    expect(hosts.sort()).toEqual([...ALLOWED_HOSTS].sort());
  });

  it('matches the browser allowlist in docs/PROVIDERS.md with CSP connect-src hosts', () => {
    const doc = readFileSync(new URL('../docs/PROVIDERS.md', import.meta.url), 'utf8');
    const section = doc.split('## Browser allowlist')[1]?.split('\n## ')[0] ?? '';
    const docHosts = [...new Set([...section.matchAll(/`([a-z0-9.-]+\.[a-z]{2,})`/g)].map((m) => m[1] ?? ''))].sort();

    const connectSrc =
      contentSecurityPolicy()
        .split(';')
        .map((d) => d.trim())
        .find((d) => d.startsWith('connect-src ')) ?? '';
    const cspHosts = [
      ...new Set(
        connectSrc
          .split(/\s+/)
          .slice(1)
          .filter((token) => token.startsWith('https://'))
          .map((token) => new URL(token).hostname),
      ),
    ].sort();

    expect(docHosts).toEqual(cspHosts);
    expect(docHosts).toEqual(['tiles.openfreemap.org']);
  });

  it('refuses any host outside the list without calling fetch', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    for (const url of ['https://example.com/', 'http://127.0.0.1:8791/', 'https://api.adsb.lol/v2/callsign/AF1234']) {
      await expect(safeFetch(url)).rejects.toBeInstanceOf(NetworkAllowlistError);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses non-https schemes even for an allowlisted host without calling fetch', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    for (const url of ['http://api.adsbdb.com/v0/callsign/AF1234', 'file:///etc/passwd']) {
      await expect(safeFetch(url)).rejects.toBeInstanceOf(NetworkAllowlistError);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('lets a listed host through and refuses redirect overrides', async () => {
    const fetchMock = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', fetchMock);
    const init: RequestInit = { headers: { accept: 'application/json' }, redirect: 'follow' };
    await safeFetch('https://api.adsbdb.com/v0/callsign/AF1234', init);
    expect(fetchMock).toHaveBeenCalledWith('https://api.adsbdb.com/v0/callsign/AF1234', {
      ...init,
      redirect: 'error',
    });
  });
});
