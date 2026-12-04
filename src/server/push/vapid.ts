import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
  timingSafeEqual,
} from 'node:crypto';

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

const b64Json = (obj: unknown): string => Buffer.from(JSON.stringify(obj)).toString('base64url');
const hkdf = (ikm: Buffer, salt: Buffer, info: Buffer | string, len: number): Buffer =>
  Buffer.from(hkdfSync('sha256', ikm, salt, info, len));

function decodeKey(value: string, length: number, firstByte?: number): Buffer | null {
  if (!value || !/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) return null;
  const buf = Buffer.from(value, 'base64url');
  return buf.length === length && (firstByte === undefined || buf[0] === firstByte) ? buf : null;
}

export const isValidP256PublicKey = (v: string): boolean => decodeKey(v, 65, 0x04) !== null;
export const isValidAuthSecret = (v: string): boolean => decodeKey(v, 16) !== null;

export function isValidVapidSubject(v: string): boolean {
  if (v.startsWith('mailto:')) return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.slice(7));
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && u.hostname.length > 0;
  } catch {
    return false;
  }
}

export function generateVapidKeys(): { publicKey: string; privateKey: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const [jwk, pub] = [privateKey.export({ format: 'jwk' }), publicKey.export({ format: 'jwk' })];
  if (!jwk.d || !pub.x || !pub.y) throw new Error('Failed to export P-256 JWK');
  const rawPub = Buffer.concat([Buffer.from([0x04]), Buffer.from(pub.x, 'base64url'), Buffer.from(pub.y, 'base64url')]);
  return { publicKey: rawPub.toString('base64url'), privateKey: jwk.d };
}

export function validateVapidConfig(config: VapidConfig): void {
  if (!isValidVapidSubject(config.subject)) throw new Error('FLAPS_VAPID_SUBJECT must be mailto: or https://');
  const pub = decodeKey(config.publicKey, 65, 0x04);
  if (!pub) throw new Error('FLAPS_VAPID_PUBLIC_KEY must be a 65-byte P-256 key');
  const priv = decodeKey(config.privateKey, 32);
  if (!priv) throw new Error('FLAPS_VAPID_PRIVATE_KEY must be a 32-byte P-256 scalar');
  const ecdh = createECDH('prime256v1');
  try {
    ecdh.setPrivateKey(priv);
  } catch {
    throw new Error('FLAPS_VAPID_PRIVATE_KEY is invalid');
  }
  const derived = ecdh.getPublicKey();
  if (derived.length !== pub.length || !timingSafeEqual(derived, pub)) {
    throw new Error('FLAPS_VAPID_PUBLIC_KEY does not match FLAPS_VAPID_PRIVATE_KEY');
  }
}

export function signVapidHeader(endpoint: string, config: VapidConfig, nowMs: number, ttlSeconds = 43_200): string {
  const pub = Buffer.from(config.publicKey, 'base64url');
  const key = createPrivateKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: pub.subarray(1, 33).toString('base64url'),
      y: pub.subarray(33, 65).toString('base64url'),
      d: config.privateKey,
    },
    format: 'jwk',
  });
  const input = `${b64Json({ typ: 'JWT', alg: 'ES256' })}.${b64Json({
    aud: new URL(endpoint).origin,
    exp: Math.floor(nowMs / 1000) + ttlSeconds,
    sub: config.subject,
  })}`;
  const sig = sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return `vapid t=${input}.${sig}, k=${config.publicKey}`;
}

export function encryptPushPayload(
  plaintext: Uint8Array,
  p256dh: string,
  auth: string,
  salt: Buffer = randomBytes(16),
): Uint8Array<ArrayBuffer> {
  if (plaintext.byteLength > 3800) throw new Error('Push payload exceeds 3800 bytes');
  const uaPub = decodeKey(p256dh, 65, 0x04);
  if (!uaPub) throw new Error('Invalid subscription p256dh key');
  const authSecret = decodeKey(auth, 16);
  if (!authSecret) throw new Error('Invalid subscription auth secret');

  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const asPub = ecdh.getPublicKey();
  const ikm = hkdf(
    ecdh.computeSecret(uaPub),
    authSecret,
    Buffer.concat([Buffer.from('WebPush: info\0'), uaPub, asPub]),
    32,
  );
  const cek = hkdf(ikm, salt, 'Content-Encoding: aes128gcm\0', 16);
  const nonce = hkdf(ikm, salt, 'Content-Encoding: nonce\0', 12);

  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const ct = Buffer.concat([
    cipher.update(Buffer.concat([plaintext, Buffer.from([0x02])])),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  const hdr = Buffer.alloc(21 + asPub.length);
  salt.copy(hdr, 0);
  hdr.writeUInt32BE(4096, 16);
  hdr.writeUInt8(asPub.length, 20);
  asPub.copy(hdr, 21);

  return Uint8Array.from(Buffer.concat([hdr, ct]));
}
