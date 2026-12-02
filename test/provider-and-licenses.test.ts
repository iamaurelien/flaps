import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkLockfile, isLicenseAllowed } from '../scripts/check-licenses.ts';
import { FakeProvider } from '../src/mock/FakeProvider.ts';

describe('FakeProvider', () => {
  it('returns deterministic flights for a fixed clock', async () => {
    const fixed = new Date('2026-06-15T12:00:00.000Z');
    const provider = new FakeProvider({ now: () => fixed });
    const first = await provider.getFlights();
    const second = await provider.getFlights();
    expect(first).toHaveLength(12);
    expect(first).toEqual(second);
    expect(new Set(first.map((f) => f.flightNumber)).size).toBe(12);

    const af = await provider.getFlightByNumber('af1234');
    expect(af?.origin).toBe('CDG');
    expect(af?.destination).toBe('JFK');
    expect(af?.delayMinutes).toBe(25);
    expect(af?.status).toBe('active');
    const lh = await provider.getFlightByNumber('LH400');
    expect(lh?.scheduledDeparture).toBe('2026-06-15T14:00:00.000Z');
    expect(await provider.getFlightByNumber('ZZ999')).toBeNull();
  });

  it('respects FLAPS_NOW environment variable', async () => {
    const prev = process.env.FLAPS_NOW;
    process.env.FLAPS_NOW = '2026-07-01T08:00:00.000Z';
    try {
      const provider = new FakeProvider();
      const lh = await provider.getFlightByNumber('LH400');
      expect(lh?.scheduledDeparture).toBe('2026-07-01T10:00:00.000Z');
    } finally {
      if (prev === undefined) delete process.env.FLAPS_NOW;
      else process.env.FLAPS_NOW = prev;
    }
  });
});

describe('check-licenses', () => {
  it('fails on a fake GPL package fixture', () => {
    const fixture = resolve('test/fixtures/gpl-lock.json');
    const res = checkLockfile(fixture);
    expect(res.violations).toHaveLength(1);
    expect(res.violations[0]?.pkg).toBe('bad-gpl-pkg');
    expect(res.violations[0]?.license).toBe('GPL-3.0-only');
  });

  it('allows LGPL only for @img/sharp-libvips-* devDependencies', () => {
    expect(isLicenseAllowed('LGPL-3.0-or-later', '@img/sharp-libvips-linux-x64', true)).toBe(true);
    expect(isLicenseAllowed('LGPL-3.0-or-later', '@img/sharp-libvips-linux-x64', false)).toBe(false);
    expect(isLicenseAllowed('LGPL-3.0-or-later', 'some-other-pkg', true)).toBe(false);
    expect(isLicenseAllowed('AGPL-3.0-only', 'evil-pkg', true)).toBe(false);
  });

  it('passes on the real package-lock.json', () => {
    const res = checkLockfile(resolve('package-lock.json'));
    expect(res.checked).toBeGreaterThan(0);
    expect(res.violations).toEqual([]);
  });
});
