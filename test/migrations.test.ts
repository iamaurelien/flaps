import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, describe, expect, it } from 'vitest';
import { openDatabase, runMigrations } from '../src/server/db/sqlite.ts';

const SQL_0005 = readFileSync(new URL('../src/server/db/migrations/0005_push.sql', import.meta.url), 'utf8');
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
  it('are replayable: a second run applies nothing and the raw 0002/0005 SQL run twice', () => {
    const db = openDatabase(':memory:');
    expect(runMigrations(db)).toEqual([]);
    db.exec(SQL_0002);
    db.exec(SQL_0002);
    db.exec(SQL_0005);
    db.exec(SQL_0005);
    expect(tableColumns(db)).toEqual(
      expect.arrayContaining([
        'flight_number',
        'sched_dep',
        'diverted_to',
        'key',
        'count',
        'source',
        'endpoint',
        'p256dh',
        'auth',
        'last_used_at',
        'revoked_at',
        'idempotency_key',
      ]),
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
    for (const table of [
      'trips',
      'flights',
      'flight_live',
      'lookup_cache',
      'request_quota',
      'push_subscriptions',
      'push_deliveries',
    ]) {
      expect((db.prepare('SELECT COUNT(*) AS n FROM sqlite_master WHERE name = ?').get(table) as { n: number }).n).toBe(
        1,
      );
    }
    db.close();
  });

  it('upgrade a J4a database: existing live positions get the adsblol source, other sources are rejected', () => {
    const dir = tmp();
    const old = new DatabaseSync(join(dir, 'flaps.db'));
    for (const file of ['0001_init.sql', '0002_flights.sql', '0003_flight_live.sql']) {
      old.exec(readFileSync(new URL(`../src/server/db/migrations/${file}`, import.meta.url), 'utf8'));
    }
    for (const file of ['0001_init.sql', '0002_flights.sql', '0003_flight_live.sql']) {
      old.prepare('INSERT INTO schema_migrations (id, applied_at) VALUES (?, 0)').run(file);
    }
    old
      .prepare(
        "INSERT INTO flights (id, flight_number, airline_iata, flight_date, origin, destination, origin_tz, destination_tz, sched_dep, sched_arr, created_at, updated_at) VALUES ('f1', 'AF1234', 'AF', '2026-06-15', 'CDG', 'JFK', 'UTC', 'UTC', 0, 1, 0, 0)",
      )
      .run();
    old.exec("INSERT INTO flight_live VALUES ('f1', 5, 1, 2, 3, 4, 5)");
    old.close();

    const db = openDatabase(dir);
    expect(db.prepare('SELECT source FROM flight_live').get()).toEqual({ source: 'adsblol' });
    expect(() => db.exec("UPDATE flight_live SET source = 'opensky'")).toThrow(/CHECK/);
    expect(runMigrations(db)).toEqual([]);
    db.close();
  });

  it('upgrade a J5 database: existing push subscriptions default to fr and reject unsupported locales', () => {
    const dir = tmp();
    const old = new DatabaseSync(join(dir, 'flaps.db'));
    const pre = [
      '0001_init.sql',
      '0002_flights.sql',
      '0003_flight_live.sql',
      '0004_flight_live_source.sql',
      '0005_push.sql',
    ];
    for (const file of pre) {
      old.exec(readFileSync(new URL(`../src/server/db/migrations/${file}`, import.meta.url), 'utf8'));
      old.prepare('INSERT INTO schema_migrations (id, applied_at) VALUES (?, 0)').run(file);
    }
    old
      .prepare(
        "INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, created_at) VALUES ('s1', 'https://web.push.apple.com/a', 'k', 'a', 1)",
      )
      .run();
    old.close();

    const db = openDatabase(dir);
    expect(db.prepare('SELECT locale FROM push_subscriptions WHERE id = ?').get('s1')).toEqual({ locale: 'fr' });
    expect(() => db.exec("UPDATE push_subscriptions SET locale = 'de'")).toThrow(/CHECK/);
    expect(runMigrations(db)).toEqual([]);
    db.close();
  });

  it('upgrade a 0006 database: existing flights keep NULL metadata and enforce length checks', () => {
    const dir = tmp();
    const old = new DatabaseSync(join(dir, 'flaps.db'));
    const pre = [
      '0001_init.sql',
      '0002_flights.sql',
      '0003_flight_live.sql',
      '0004_flight_live_source.sql',
      '0005_push.sql',
      '0006_push_locale.sql',
    ];
    for (const file of pre) {
      old.exec(readFileSync(new URL(`../src/server/db/migrations/${file}`, import.meta.url), 'utf8'));
      old.prepare('INSERT INTO schema_migrations (id, applied_at) VALUES (?, 0)').run(file);
    }
    old
      .prepare(
        "INSERT INTO flights (id, flight_number, airline_iata, flight_date, origin, destination, origin_tz, destination_tz, sched_dep, sched_arr, created_at, updated_at) VALUES ('f1', 'AF1234', 'AF', '2026-06-15', 'CDG', 'JFK', 'UTC', 'UTC', 0, 1, 0, 0)",
      )
      .run();
    old.close();

    const db = openDatabase(dir);
    expect(
      db
        .prepare(
          'SELECT departure_terminal, departure_gate, arrival_terminal, arrival_gate, aircraft_type, registration FROM flights WHERE id = ?',
        )
        .get('f1'),
    ).toEqual({
      departure_terminal: null,
      departure_gate: null,
      arrival_terminal: null,
      arrival_gate: null,
      aircraft_type: null,
      registration: null,
    });
    expect(() => db.prepare('UPDATE flights SET departure_gate = ? WHERE id = ?').run('G'.repeat(17), 'f1')).toThrow(
      /CHECK/,
    );
    expect(() => db.prepare('UPDATE flights SET aircraft_type = ? WHERE id = ?').run('A'.repeat(41), 'f1')).toThrow(
      /CHECK/,
    );
    expect(runMigrations(db)).toEqual([]);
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
