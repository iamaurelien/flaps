import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, describe, expect, it } from 'vitest';
import { openDatabase, runMigrations } from '../src/server/db/sqlite.ts';

const SQL_0002 = readFileSync(new URL('../src/server/db/migrations/0002_flights.sql', import.meta.url), 'utf8');
const SQL_0001 = readFileSync(new URL('../src/server/db/migrations/0001_init.sql', import.meta.url), 'utf8');
const dirs: string[] = [];
const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'flaps-migrations-'));
  dirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const tableColumns = (db: DatabaseSync): string[] =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).flatMap((t) =>
    (db.prepare(`PRAGMA table_info(${t.name})`).all() as Array<{ name: string }>).map((c) => c.name),
  );

describe('migrations', () => {
  it('are replayable: a second run applies nothing and the raw 0002 SQL runs twice', () => {
    const db = openDatabase(':memory:');
    expect(runMigrations(db)).toEqual([]);
    db.exec(SQL_0002);
    db.exec(SQL_0002);
    expect(tableColumns(db)).toEqual(
      expect.arrayContaining(['flight_number', 'sched_dep', 'diverted_to', 'key', 'count']),
    );
    db.close();
  });

  it('upgrade a J0 database file without losing its user', () => {
    const dir = tmp();
    const old = new DatabaseSync(join(dir, 'flaps.db'));
    old.exec(SQL_0001);
    old.prepare('INSERT INTO users (id, display_name, created_at) VALUES (?, ?, ?)').run('u1', 'Owner', 1);
    old.close();
    const db = openDatabase(dir);
    expect((db.prepare('SELECT display_name FROM users').get() as { display_name: string }).display_name).toBe('Owner');
    expect(runMigrations(db)).toEqual([]);
    for (const table of ['trips', 'flights', 'lookup_cache', 'request_quota']) {
      expect((db.prepare('SELECT COUNT(*) AS n FROM sqlite_master WHERE name = ?').get(table) as { n: number }).n).toBe(
        1,
      );
    }
    db.close();
  });

  it('store no PNR, seat or booking column anywhere', () => {
    const db = openDatabase(':memory:');
    expect(tableColumns(db).filter((c) => /pnr|seat|booking/i.test(c))).toEqual([]);
    db.close();
  });

  it('enforce flight invariants at the database level', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(SQL_0002);
    const insert = db.prepare(
      "INSERT INTO flights (id, flight_number, airline_iata, flight_date, origin, destination, origin_tz, destination_tz, sched_dep, sched_arr, created_at, updated_at) VALUES (?, ?, 'AF', ?, ?, ?, 'Europe/Paris', 'Europe/Paris', 0, ?, 0, 0)",
    );
    const ok = ['ok', 'AF1234', '2026-06-15', 'CDG', 'JFK'];
    expect(() => insert.run(...ok, 1)).not.toThrow();
    expect(() => insert.run(...ok, 1)).toThrow(/UNIQUE/);
    expect(() => insert.run('same', 'AF1234', '2026-06-15', 'CDG', 'CDG', 1)).toThrow(/CHECK/);
    expect(() => insert.run('order', 'AF1235', '2026-06-15', 'CDG', 'JFK', 0)).toThrow(/CHECK/);
    expect(() => insert.run('date', 'AF1236', '2026-6-15', 'CDG', 'JFK', 1)).toThrow(/CHECK/);
    expect(() => insert.run('number', 'A1', '2026-06-15', 'CDG', 'JFK', 1)).toThrow(/CHECK/);
    db.close();
  });
});
