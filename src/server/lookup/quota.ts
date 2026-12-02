import type { DatabaseSync } from 'node:sqlite';

export const DEFAULT_DAILY_QUOTA = 400;

/** Persistent daily UTC request quota backed by the `request_quota` SQLite table. */
export class RequestQuota {
  readonly #db: DatabaseSync;
  readonly #now: () => number;

  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.#db = db;
    this.#now = now;
  }

  #utcDay(): string {
    return new Date(this.#now()).toISOString().slice(0, 10);
  }

  count(source: string): number {
    const row = this.#db
      .prepare('SELECT count FROM request_quota WHERE source = ? AND day = ?')
      .get(source, this.#utcDay()) as { count: number } | undefined;
    return row?.count ?? 0;
  }

  /** Atomically increments the daily counter if below `limit`. Returns false when exhausted. */
  consume(source: string, limit: number = DEFAULT_DAILY_QUOTA): boolean {
    const day = this.#utcDay();
    this.#db.prepare('INSERT OR IGNORE INTO request_quota (source, day, count) VALUES (?, ?, 0)').run(source, day);
    const res = this.#db
      .prepare('UPDATE request_quota SET count = count + 1 WHERE source = ? AND day = ? AND count < ?')
      .run(source, day, limit);
    return Number(res.changes) > 0;
  }
}
