import { createHash, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export interface UserRecord {
  id: string;
  displayName: string;
  createdAt: number;
}

export interface PasskeyRecord {
  id: string;
  userId: string;
  publicKey: Uint8Array;
  counter: number;
  transports: string[];
  deviceType: string;
  backedUp: boolean;
  createdAt: number;
  lastUsedAt: number | null;
}

export interface AuthSession {
  idHash: string;
  userId: string;
  displayName: string;
  credentialId: string;
  createdAt: number;
  expiresAt: number;
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

const SETUP_TOKEN_TTL_MS = 15 * 60_000;
const CHALLENGE_TTL_MS = 2 * 60_000;

interface PendingChallenge {
  challenge: string;
  kind: 'registration' | 'authentication';
  user?: UserRecord;
  setupTokenHash?: string;
  expiresAt: number;
}

export class AuthStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;
  readonly #challenges = new Map<string, PendingChallenge>();

  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.#db = db;
    this.#now = now;
  }

  close(): void {
    this.#db.close();
  }

  countUsers(): number {
    const row = this.#db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number };
    return row.n;
  }

  issueSetupToken(): { token: string; expiresAt: number } {
    const token = randomToken(32);
    const now = this.#now();
    const expiresAt = now + SETUP_TOKEN_TTL_MS;
    this.#db
      .prepare('INSERT INTO setup_tokens (token_hash, created_at, expires_at, used_at) VALUES (?, ?, ?, NULL)')
      .run(sha256Hex(token), now, expiresAt);
    return { token, expiresAt };
  }

  isSetupTokenValid(token: string): boolean {
    const row = this.#db
      .prepare('SELECT expires_at, used_at FROM setup_tokens WHERE token_hash = ?')
      .get(sha256Hex(token)) as { expires_at: number; used_at: number | null } | undefined;
    return Boolean(row && row.used_at === null && row.expires_at > this.#now());
  }

  storeChallenge(entry: Omit<PendingChallenge, 'expiresAt'>): string {
    const now = this.#now();
    for (const [k, v] of this.#challenges) {
      if (v.expiresAt <= now) this.#challenges.delete(k);
    }
    const id = randomToken(16);
    this.#challenges.set(id, { ...entry, expiresAt: now + CHALLENGE_TTL_MS });
    return id;
  }

  consumeChallenge(id: string, kind: PendingChallenge['kind']): PendingChallenge | null {
    const entry = this.#challenges.get(id);
    if (!entry) return null;
    this.#challenges.delete(id);
    if (entry.kind !== kind || entry.expiresAt <= this.#now()) return null;
    return entry;
  }

  completeInitialRegistration(
    setupTokenHash: string,
    user: UserRecord,
    passkey: Omit<PasskeyRecord, 'userId' | 'createdAt' | 'lastUsedAt'>,
  ): boolean {
    const now = this.#now();
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.#db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number };
      if (existing.n > 0) {
        this.#db.exec('ROLLBACK');
        return false;
      }
      const res = this.#db
        .prepare('UPDATE setup_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?')
        .run(now, setupTokenHash, now);
      if (res.changes !== 1) {
        this.#db.exec('ROLLBACK');
        return false;
      }
      this.#db
        .prepare('INSERT INTO users (id, display_name, created_at) VALUES (?, ?, ?)')
        .run(user.id, user.displayName, user.createdAt);
      this.#db
        .prepare(
          'INSERT INTO passkeys (id, user_id, public_key, counter, transports, device_type, backed_up, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)',
        )
        .run(
          passkey.id,
          user.id,
          passkey.publicKey,
          passkey.counter,
          JSON.stringify(passkey.transports),
          passkey.deviceType,
          passkey.backedUp ? 1 : 0,
          now,
        );
      this.#db.exec('COMMIT');
      return true;
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    }
  }

  getPasskey(id: string): PasskeyRecord | null {
    const row = this.#db
      .prepare(
        'SELECT id, user_id, public_key, counter, transports, device_type, backed_up, created_at, last_used_at FROM passkeys WHERE id = ?',
      )
      .get(id) as
      | {
          id: string;
          user_id: string;
          public_key: Uint8Array;
          counter: number;
          transports: string;
          device_type: string;
          backed_up: number;
          created_at: number;
          last_used_at: number | null;
        }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      userId: row.user_id,
      publicKey: Uint8Array.from(row.public_key),
      counter: row.counter,
      transports: JSON.parse(row.transports) as string[],
      deviceType: row.device_type,
      backedUp: row.backed_up === 1,
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
    };
  }

  updatePasskeyUsage(id: string, counter: number): void {
    this.#db.prepare('UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?').run(counter, this.#now(), id);
  }

  createSession(userId: string, credentialId: string, ttlDays: number): { cookieValue: string; expiresAt: number } {
    const cookieValue = randomToken(32);
    const now = this.#now();
    const expiresAt = now + ttlDays * 86_400_000;
    this.#db
      .prepare(
        'INSERT INTO sessions (id_hash, user_id, credential_id, created_at, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, NULL)',
      )
      .run(sha256Hex(cookieValue), userId, credentialId, now, expiresAt);
    return { cookieValue, expiresAt };
  }

  resolveSession(cookieValue: string | undefined): AuthSession | null {
    if (!cookieValue) return null;
    const row = this.#db
      .prepare(
        `SELECT s.id_hash, s.user_id, u.display_name, s.credential_id, s.created_at, s.expires_at, s.revoked_at
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.id_hash = ?`,
      )
      .get(sha256Hex(cookieValue)) as
      | {
          id_hash: string;
          user_id: string;
          display_name: string;
          credential_id: string;
          created_at: number;
          expires_at: number;
          revoked_at: number | null;
        }
      | undefined;
    if (!row || row.revoked_at !== null || row.expires_at <= this.#now()) return null;
    return {
      idHash: row.id_hash,
      userId: row.user_id,
      displayName: row.display_name,
      credentialId: row.credential_id,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
    };
  }

  revokeSession(cookieValue: string | undefined): void {
    if (!cookieValue) return;
    this.#db
      .prepare('UPDATE sessions SET revoked_at = ? WHERE id_hash = ? AND revoked_at IS NULL')
      .run(this.#now(), sha256Hex(cookieValue));
  }
}
