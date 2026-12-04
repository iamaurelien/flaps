import { getMessages, type Locale } from './i18n/index.ts';
import type { FlightStatus } from './types.ts';

export type PushTransition = 'takeoff' | 'landing';
export interface PushFlightSnapshot {
  id: string;
  flightNumber: string;
  flightDate: string;
  originIata: string;
  destinationIata: string;
  divertedToIata?: string | null;
  status: FlightStatus;
  delayMinutes: number;
}
export interface DeclarativePushPayload {
  web_push: 8030;
  notification: {
    title: string;
    body: string;
    navigate: string;
    lang: Locale;
    tag: string;
    icon: string;
    mutable: false;
  };
}
export interface PushStatusResponse {
  configured: boolean;
  publicKey: string | null;
  activeSubscriptions: number;
}

export const buildIdempotencyKey = (id: string, transition: PushTransition, date: string): string =>
  `${id}:${transition}:${date}`;

export function detectFlightTransition(prev: FlightStatus | null, next: FlightStatus): PushTransition | null {
  if (prev === null || prev === next) return null;
  if (prev === 'scheduled' && next === 'active') return 'takeoff';
  return (prev === 'scheduled' || prev === 'active') && (next === 'landed' || next === 'diverted') ? 'landing' : null;
}

export function buildPushPayload(
  flight: PushFlightSnapshot,
  transition: PushTransition,
  origin: string,
  locale: Locale = 'fr',
): DeclarativePushPayload {
  const pushText = getMessages(locale).push;
  const base = origin.replace(/\/+$/, '');
  const [dep, arr] = [flight.originIata.trim().toUpperCase(), flight.destinationIata.trim().toUpperCase()];
  const div = flight.divertedToIata?.trim().toUpperCase() || null;
  const line =
    transition === 'takeoff' ? pushText.takeoffBody : div ? pushText.divertedBody(div) : pushText.landingBody(arr);
  const delay = Number.isFinite(flight.delayMinutes) && flight.delayMinutes > 0 ? Math.round(flight.delayMinutes) : 0;
  return {
    web_push: 8030,
    notification: {
      title: `${flight.flightNumber.trim().toUpperCase()} · ${dep} → ${arr}`,
      body: delay > 0 ? `${line} · ${pushText.delaySuffix(delay)}` : line,
      navigate: `${base}/#/flights/${encodeURIComponent(flight.id)}`,
      lang: locale,
      tag: `flaps:${flight.id}:${transition}`,
      icon: `${base}/icons/icon-192.png`,
      mutable: false,
    },
  };
}

export function resolveSameOriginNavigateUrl(raw: unknown, allowedOrigin: string, fallbackPath = '/#/flights'): string {
  const origin = new URL(allowedOrigin).origin;
  const fallback = `${origin}${fallbackPath}`;
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    const parsed = new URL(raw, origin);
    return parsed.origin === origin ? parsed.href : fallback;
  } catch {
    return fallback;
  }
}

export function parseDeclarativePushPayload(raw: unknown, allowedOrigin: string): DeclarativePushPayload | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const rec = raw as Record<string, unknown>;
  if (rec.web_push !== 8030 || typeof rec.notification !== 'object' || rec.notification === null) return null;
  const n = rec.notification as Record<string, unknown>;
  if (typeof n.title !== 'string' || !n.title.trim()) return null;
  const origin = new URL(allowedOrigin).origin;
  return {
    web_push: 8030,
    notification: {
      title: n.title,
      body: typeof n.body === 'string' ? n.body : '',
      navigate: resolveSameOriginNavigateUrl(n.navigate ?? rec.navigate, origin),
      lang: n.lang === 'es' ? 'es' : 'fr',
      tag: typeof n.tag === 'string' && n.tag ? n.tag : 'flaps:flight',
      icon: resolveSameOriginNavigateUrl(n.icon, origin, '/icons/icon-192.png'),
      mutable: false,
    },
  };
}

export function base64UrlToUint8Array(value: string): Uint8Array<ArrayBuffer> | null {
  if (!value || !/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) return null;
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4);
  try {
    return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}
