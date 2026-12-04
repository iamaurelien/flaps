import { describe, expect, it } from 'vitest';
import {
  base64UrlToUint8Array,
  buildIdempotencyKey,
  buildPushPayload,
  detectFlightTransition,
  type PushFlightSnapshot,
  parseDeclarativePushPayload,
  resolveSameOriginNavigateUrl,
} from './push.ts';

const ORIGIN = 'https://flaps.example';

const BASE_FLIGHT: PushFlightSnapshot = {
  id: '11111111-2222-3333-4444-555555555555',
  flightNumber: 'AF1234',
  flightDate: '2026-06-15',
  originIata: 'CDG',
  destinationIata: 'JFK',
  divertedToIata: null,
  status: 'active',
  delayMinutes: 0,
};

describe('buildPushPayload', () => {
  it('produces a valid Declarative Web Push payload with web_push 8030 and navigate', () => {
    const payload = buildPushPayload(BASE_FLIGHT, 'takeoff', `${ORIGIN}/`);
    expect(payload.web_push).toBe(8030);
    expect(payload.notification.navigate).toBe(`${ORIGIN}/#/flights/${BASE_FLIGHT.id}`);
    expect(payload.notification.title).toBe('AF1234 · CDG → JFK');
    expect(payload.notification.body).toBe('Décollage confirmé');
    expect(payload.notification.icon).toBe(`${ORIGIN}/icons/icon-192.png`);
    expect(payload.notification.tag).toBe(`flaps:${BASE_FLIGHT.id}:takeoff`);
    expect(payload.notification.lang).toBe('fr');
    expect(payload.notification.mutable).toBe(false);
  });

  it('includes delay on takeoff and handles landing and diversion', () => {
    const delayed = buildPushPayload({ ...BASE_FLIGHT, delayMinutes: 25 }, 'takeoff', ORIGIN);
    expect(delayed.notification.body).toBe('Décollage confirmé · Retard +25 min');

    const landed = buildPushPayload({ ...BASE_FLIGHT, status: 'landed', delayMinutes: 0 }, 'landing', ORIGIN);
    expect(landed.notification.body).toBe('Atterri à JFK');

    const diverted = buildPushPayload(
      { ...BASE_FLIGHT, status: 'diverted', divertedToIata: 'BOS', delayMinutes: 15 },
      'landing',
      ORIGIN,
    );
    expect(diverted.notification.body).toBe('Atterri à BOS (dérouté) · Retard +15 min');
  });

  it('never leaks PNR, seat or personal fields even if injected on the flight object', () => {
    const tainted = {
      ...BASE_FLIGHT,
      pnr: 'XK92QZ',
      bookingRef: 'BOOK777',
      seat: '14A',
      passenger: 'Jean Dupont',
      email: 'pilot@example.com',
    } as PushFlightSnapshot;

    for (const transition of ['takeoff', 'landing'] as const) {
      const serialized = JSON.stringify(buildPushPayload(tainted, transition, ORIGIN));
      expect(serialized).not.toContain('XK92QZ');
      expect(serialized).not.toContain('BOOK777');
      expect(serialized).not.toContain('14A');
      expect(serialized).not.toContain('Jean Dupont');
      expect(serialized).not.toContain('pilot@example.com');
    }
  });
});

describe('detectFlightTransition and idempotency key', () => {
  it('detects takeoff and landing transitions only', () => {
    expect(detectFlightTransition(null, 'active')).toBeNull();
    expect(detectFlightTransition('scheduled', 'scheduled')).toBeNull();
    expect(detectFlightTransition('scheduled', 'active')).toBe('takeoff');
    expect(detectFlightTransition('active', 'landed')).toBe('landing');
    expect(detectFlightTransition('active', 'diverted')).toBe('landing');
    expect(detectFlightTransition('scheduled', 'landed')).toBe('landing');
    expect(detectFlightTransition('landed', 'diverted')).toBeNull();
    expect(detectFlightTransition('scheduled', 'cancelled')).toBeNull();
    expect(detectFlightTransition('cancelled', 'active')).toBeNull();
  });

  it('builds a deterministic idempotency key from flight id, transition and date', () => {
    expect(buildIdempotencyKey('f-1', 'takeoff', '2026-06-15')).toBe('f-1:takeoff:2026-06-15');
  });
});

describe('parseDeclarativePushPayload and navigation guard', () => {
  it('parses a valid declarative payload and blocks cross-origin navigate/icon URLs', () => {
    const valid = buildPushPayload(BASE_FLIGHT, 'takeoff', ORIGIN);
    expect(parseDeclarativePushPayload(valid, ORIGIN)).toEqual(valid);

    const evil = {
      web_push: 8030,
      notification: {
        title: 'AF1234 · CDG → JFK',
        body: 'Décollage confirmé',
        navigate: 'https://evil.example/phish',
        icon: 'https://evil.example/x.png',
      },
    };
    const parsed = parseDeclarativePushPayload(evil, ORIGIN);
    expect(parsed?.notification.navigate).toBe(`${ORIGIN}/#/flights`);
    expect(parsed?.notification.icon).toBe(`${ORIGIN}/icons/icon-192.png`);
    expect(parsed?.notification.tag).toBe('flaps:flight');
  });

  it('rejects non-declarative or malformed payloads', () => {
    expect(parseDeclarativePushPayload(null, ORIGIN)).toBeNull();
    expect(parseDeclarativePushPayload({ web_push: 1234, notification: { title: 'Hi' } }, ORIGIN)).toBeNull();
    expect(parseDeclarativePushPayload({ web_push: 8030, notification: null }, ORIGIN)).toBeNull();
    expect(parseDeclarativePushPayload({ web_push: 8030, notification: { title: '   ' } }, ORIGIN)).toBeNull();
  });

  it('resolves relative and invalid navigate URLs safely', () => {
    expect(resolveSameOriginNavigateUrl('/#/flights/abc', ORIGIN)).toBe(`${ORIGIN}/#/flights/abc`);
    expect(resolveSameOriginNavigateUrl('', ORIGIN)).toBe(`${ORIGIN}/#/flights`);
    expect(resolveSameOriginNavigateUrl('http://[::1', ORIGIN)).toBe(`${ORIGIN}/#/flights`);
  });
});

describe('base64UrlToUint8Array', () => {
  it('decodes base64url strings and rejects invalid inputs', () => {
    expect([...(base64UrlToUint8Array('AQID') ?? [])]).toEqual([1, 2, 3]);
    expect([...(base64UrlToUint8Array('-_8') ?? [])]).toEqual([0xfb, 0xff]);
    expect(base64UrlToUint8Array('')).toBeNull();
    expect(base64UrlToUint8Array('a')).toBeNull();
    expect(base64UrlToUint8Array('not+valid/base64=')).toBeNull();
  });
});
