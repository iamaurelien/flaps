import { BlockList, isIP } from 'node:net';
import type { ProviderName } from '../shared/types.ts';
import type { LogLevel } from './logger.ts';
import { type VapidConfig, validateVapidConfig } from './push/vapid.ts';

export interface Config {
  host: string;
  allowPublicBind: boolean;
  port: number;
  origin: string;
  rpId: string;
  rpName: string;
  dataDir: string;
  staticDir: string;
  serveStatic: boolean;
  trustedProxies: string[];
  sessionTtlDays: number;
  cookieSecure: boolean;
  provider: ProviderName;
  seedFake: boolean;
  logLevel: LogLevel;
  vapid: VapidConfig | null;
}

export class ConfigError extends Error {
  override name = 'ConfigError';
}

type Env = Record<string, string | undefined>;

const LOCALHOST_NAMES = new Set(['localhost', '127.0.0.1', '[::1]']);
const WILDCARD_HOSTS = new Set(['0.0.0.0', '::', '[::]', '']);
const PROVIDERS = new Set<ProviderName>(['fake', 'adsblol']);
const LOG_LEVELS = new Set<LogLevel>(['debug', 'info', 'warn', 'error']);

const PRIVATE_ADDRESSES = (() => {
  const list = new BlockList();
  for (const [net, prefix, type] of [
    ['127.0.0.0', 8, 'ipv4'],
    ['10.0.0.0', 8, 'ipv4'],
    ['172.16.0.0', 12, 'ipv4'],
    ['192.168.0.0', 16, 'ipv4'],
    ['169.254.0.0', 16, 'ipv4'],
    ['100.64.0.0', 10, 'ipv4'], // privacy-ok
    ['::1', 128, 'ipv6'],
    ['fc00::', 7, 'ipv6'],
    ['fe80::', 10, 'ipv6'],
  ] as const) {
    list.addSubnet(net, prefix, type);
  }
  return list;
})();

export function normalizeIp(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.toLowerCase().startsWith('::ffff:')) {
    const v4 = trimmed.slice(7);
    if (isIP(v4) === 4) return v4;
  }
  return trimmed;
}

export function isPrivateIp(raw: string): boolean {
  const ip = normalizeIp(raw);
  const kind = isIP(ip);
  if (kind === 0) return false;
  return PRIVATE_ADDRESSES.check(ip, kind === 4 ? 'ipv4' : 'ipv6');
}

function isPrivateHost(hostname: string): boolean {
  const bare = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return bare === 'localhost' || isPrivateIp(bare);
}

function str(env: Env, key: string, fallback: string): string {
  const v = env[key]?.trim();
  return v === undefined || v === '' ? fallback : v;
}

function int(env: Env, key: string, fallback: number, min: number, max: number): number {
  const raw = env[key]?.trim();
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new ConfigError(`${key} must be an integer in [${min}, ${max}]`);
  }
  return n;
}

function bool(env: Env, key: string, fallback: boolean): boolean {
  const raw = env[key]?.trim().toLowerCase();
  if (raw === undefined || raw === '') return fallback;
  if (['1', 'true', 'yes', 'on'].includes(raw)) return true;
  if (['0', 'false', 'no', 'off'].includes(raw)) return false;
  throw new ConfigError(`${key} must be a boolean`);
}

export function loadConfig(env: Env = process.env): Config {
  const host = str(env, 'HOST', '127.0.0.1');
  const allowPublicBind = bool(env, 'ALLOW_PUBLIC_BIND', false);
  if (!allowPublicBind && (WILDCARD_HOSTS.has(host) || !isPrivateHost(host))) {
    throw new ConfigError(
      'HOST must be loopback or private (refusing 0.0.0.0/public bind without ALLOW_PUBLIC_BIND=1)',
    );
  }

  const origin = str(env, 'ORIGIN', 'http://localhost:5173').replace(/\/+$/, '');
  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    throw new ConfigError('ORIGIN must be an absolute URL');
  }
  const isLocalOrigin = LOCALHOST_NAMES.has(originUrl.hostname);
  if (originUrl.protocol !== 'https:' && !(originUrl.protocol === 'http:' && isLocalOrigin)) {
    throw new ConfigError('ORIGIN must be https:// (http:// is only allowed for localhost)');
  }

  const rpId = str(env, 'RP_ID', originUrl.hostname);
  if (originUrl.hostname !== rpId && !originUrl.hostname.endsWith(`.${rpId}`)) {
    throw new ConfigError('RP_ID must equal the ORIGIN hostname or be a parent domain of it');
  }

  const cookieSecure = bool(env, 'COOKIE_SECURE', !isLocalOrigin);
  if (!cookieSecure && !isLocalOrigin) {
    throw new ConfigError('COOKIE_SECURE=false is only allowed with a localhost ORIGIN');
  }

  const provider = str(env, 'FLAPS_PROVIDER', 'fake') as ProviderName;
  if (!PROVIDERS.has(provider)) {
    throw new ConfigError('FLAPS_PROVIDER must be fake|adsblol');
  }

  const logLevel = str(env, 'LOG_LEVEL', 'info') as LogLevel;
  if (!LOG_LEVELS.has(logLevel)) {
    throw new ConfigError('LOG_LEVEL must be debug|info|warn|error');
  }

  const [vapidPub, vapidPriv, vapidSub] = [
    str(env, 'FLAPS_VAPID_PUBLIC_KEY', ''),
    str(env, 'FLAPS_VAPID_PRIVATE_KEY', ''),
    str(env, 'FLAPS_VAPID_SUBJECT', ''),
  ];
  let vapid: VapidConfig | null = null;
  if (vapidPub || vapidPriv || vapidSub) {
    if (!vapidPub || !vapidPriv || !vapidSub) {
      throw new ConfigError('FLAPS_VAPID_PUBLIC_KEY, FLAPS_VAPID_PRIVATE_KEY and FLAPS_VAPID_SUBJECT must all be set');
    }
    vapid = { publicKey: vapidPub, privateKey: vapidPriv, subject: vapidSub };
    try {
      validateVapidConfig(vapid);
    } catch (err) {
      throw new ConfigError(err instanceof Error ? err.message : 'Invalid VAPID configuration');
    }
  }

  return {
    host,
    allowPublicBind,
    port: int(env, 'PORT', 8791, 1, 65535),
    origin,
    rpId,
    rpName: str(env, 'RP_NAME', 'Flaps'),
    dataDir: str(env, 'DATA_DIR', './data'),
    staticDir: str(env, 'STATIC_DIR', './dist/web'),
    serveStatic: bool(env, 'SERVE_STATIC', true),
    trustedProxies: str(env, 'TRUSTED_PROXIES', '127.0.0.1,::1')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    sessionTtlDays: int(env, 'SESSION_TTL_DAYS', 30, 1, 400),
    cookieSecure,
    provider,
    seedFake: bool(env, 'FLAPS_SEED_FAKE', false),
    logLevel,
    vapid,
  };
}
