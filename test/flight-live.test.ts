import { describe, expect, it } from 'vitest';
import type { NewFlight } from '../src/server/flights/repo.ts';
import { buildTestEnv, NOW_MS } from './helpers.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;

function newFlight(
  env: ReturnType<typeof buildTestEnv>,
  number: string,
  depOffsetMin: number,
  status: NewFlight['status'],
) {
  const cdg = env.airports.get('CDG');
  const jfk = env.airports.get('JFK');
  if (!cdg || !jfk) throw new Error('airports');
  const schedDep = NOW_MS + depOffsetMin * MIN;
  return env.repo.insert({
    flightNumber: number,
    airlineIata: number.slice(0, 2),
    airlineName: null,
    flightDate: new Date(schedDep).toISOString().slice(0, 10),
    origin: cdg,
    destination: jfk,
    divertedTo: null,
    schedDep,
    schedArr: schedDep + 8 * HOUR,
    actualDep: null,
    actualArr: null,
    delayMin: 0,
    status,
    source: 'manual',
    tripId: null,
    arrivalDayOffset: undefined,
  });
}

describe('FlightRepo live position and tracking', () => {
  it('stores, replaces and clears the live position, and cascades on delete', () => {
    const env = buildTestEnv();
    const f = newFlight(env, 'AF1234', -60, 'active');
    if (!f) throw new Error('insert');
    expect(f.live).toBeNull();

    const pos = {
      lat: 49.5,
      lon: -20.25,
      altitudeFt: 36_000,
      groundSpeedKt: 480,
      headingDeg: 281.5,
      source: 'adsblol' as const,
    };
    env.repo.saveLive(f.id, pos, NOW_MS);
    expect(env.repo.get(f.id)?.live).toEqual({ ...pos, observedAt: new Date(NOW_MS).toISOString() });
    env.repo.saveLive(f.id, { ...pos, lat: 50 }, NOW_MS + MIN);
    expect(env.repo.list()[0]?.live?.lat).toBe(50);
    expect(env.db.prepare('SELECT COUNT(*) AS n FROM flight_live').get()).toEqual({ n: 1 });

    env.repo.clearLive(f.id);
    expect(env.repo.get(f.id)?.live).toBeNull();
    env.repo.saveLive(f.id, pos, NOW_MS);
    env.repo.delete(f.id);
    expect(env.db.prepare('SELECT COUNT(*) AS n FROM flight_live').get()).toEqual({ n: 0 });
  });

  it('applyTracking changes only the given fields', () => {
    const env = buildTestEnv();
    const f = newFlight(env, 'AF1234', -60, 'scheduled');
    if (!f) throw new Error('insert');
    env.repo.applyTracking(f.id, { status: 'active', actualDep: NOW_MS - 35 * MIN, delayMin: 25 });
    const after = env.repo.get(f.id);
    expect(after).toMatchObject({ status: 'active', delayMinutes: 25, actualArrival: null });
    expect(after?.actualDeparture).toBe(new Date(NOW_MS - 35 * MIN).toISOString());
    env.repo.applyTracking(f.id, { status: 'landed', actualArr: NOW_MS });
    expect(env.repo.get(f.id)).toMatchObject({ status: 'landed', delayMinutes: 25 });
  });

  it('listTrackable keeps unfinished flights that reached their window', () => {
    const env = buildTestEnv();
    const ids = {
      soon: newFlight(env, 'AF1', 30, 'scheduled')?.id,
      far: newFlight(env, 'AF2', 24 * 60, 'scheduled')?.id,
      flying: newFlight(env, 'AF3', -180, 'active')?.id,
      over: newFlight(env, 'AF4', -20 * 60, 'active')?.id,
      landed: newFlight(env, 'AF5', -180, 'landed')?.id,
      cancelled: newFlight(env, 'AF6', 30, 'cancelled')?.id,
    };
    const got = env.repo.listTrackable(NOW_MS).map((f) => f.id);
    // An active flight past its window stays listed until the tracker closes it out.
    expect(got).toEqual([ids.over, ids.flying, ids.soon]);
  });
});
