import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ALLOWED_HOSTS } from '../src/server/net/allowlist.ts';
import { AdsbLolProvider } from '../src/server/providers/adsblol.ts';
import { NoaaWeather } from '../src/server/weather/noaa.ts';
import { buildTestEnv, documentedUrlPatterns, documentedUrlTemplates, trapFetch } from './helpers.ts';

afterEach(() => vi.unstubAllGlobals());

const json = (body: unknown) => new Response(JSON.stringify(body));

describe('outbound requests are limited to docs/PROVIDERS.md', () => {
  it('documents one URL template per allowlisted host, and nothing else', () => {
    const hosts = documentedUrlTemplates().map((t) => new URL(t.replace(/\{[A-Za-z]+\}/g, 'x')).hostname);
    expect(hosts.sort()).toEqual([...ALLOWED_HOSTS].sort());
  });

  it('every https URL written in the server sources is a prefix of a documented template', () => {
    const templates = documentedUrlTemplates();
    const browserOnly = /^https:\/\/tiles\.openfreemap\.org\//; // browser allowlist, in the CSP
    const unknown: string[] = [];
    const walk = (dir: URL) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const child = new URL(e.name + (e.isDirectory() ? '/' : ''), dir);
        if (e.isDirectory()) walk(child);
        else if (/\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name)) {
          for (const [url] of readFileSync(child, 'utf8').matchAll(/https:\/\/[^'"` )]+/g)) {
            if (!browserOnly.test(url) && !templates.some((t) => t.startsWith(url))) unknown.push(`${e.name}: ${url}`);
          }
        }
      }
    };
    walk(new URL('../src/server/', import.meta.url));
    walk(new URL('../src/mock/', import.meta.url));
    expect(unknown).toEqual([]);
  });

  it('the fetch trap flags an undocumented URL, even when the caller swallows the error', async () => {
    const trap = trapFetch(() => json({}));
    for (const url of [
      'https://api.adsb.lol/v2/hex/abc123',
      'https://aviationweather.gov/api/data/taf?ids=KJFK',
      'https://api.adsbdb.com/v0/aircraft/abc',
      'https://example.com/',
    ]) {
      await fetch(url).catch(() => undefined);
    }
    await fetch('https://api.adsb.lol/v2/callsign/AFR1234');
    expect(trap.violations).toHaveLength(4);
    expect(trap.calls.map((c) => c.url)).toEqual(['https://api.adsb.lol/v2/callsign/AFR1234']);
  });

  it('the documented templates accept the real adapters requests', async () => {
    const env = buildTestEnv();
    const trap = trapFetch((url) => json(url.hostname === 'api.adsb.lol' ? { ac: [] } : []));
    await new AdsbLolProvider(env.db).observe(
      {
        flightNumber: 'AF1234',
        callsign: 'AFR1234',
        origin: { lat: 49, lon: 2.5 },
        destination: { lat: 40.6, lon: -73.8 },
        schedDep: 0,
        schedArr: 1,
      },
      new Date(),
    );
    await new NoaaWeather(env.db).get(['LFPG', 'KJFK']);
    expect(trap.calls).toHaveLength(2);
    expect(trap.violations).toEqual([]);
    expect(documentedUrlPatterns().length).toBe(3);
  });
});
