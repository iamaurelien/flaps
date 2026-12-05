import { describe, expect, it } from 'vitest';
import {
  isCalendarDate,
  isFlightDate,
  isIata,
  isTime,
  isUuid,
  parseFlightNumber,
  parseOptionalMeta,
} from './validate.ts';

const NOW = Date.UTC(2026, 0, 1);
// RFC 4122 test UUID
const UUID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

describe('parseFlightNumber', () => {
  it.each([
    ['af1234', 'AF1234'],
    ['AF 1234', 'AF1234'],
    ['AF012', 'AF12'],
    ['af0012', 'AF12'],
    ['U2 2345', 'U22345'],
    ['LH400', 'LH400'],
    ['AF1234A', 'AF1234A'],
    ['12AB', null],
    ['AF', null],
    ['AF12345', null],
    ['AFR1234', null],
    ['', null],
    ['AF-123', null],
  ])('%s → %s', (input, expected) => {
    expect(parseFlightNumber(input)).toBe(expected);
  });
});

describe('dates, times and codes', () => {
  it('accepts only real calendar dates', () => {
    expect(isCalendarDate('2024-02-29')).toBe(true);
    expect(isCalendarDate('2026-02-29')).toBe(false);
    expect(isCalendarDate('2026-04-31')).toBe(false);
    expect(isCalendarDate('2026-13-01')).toBe(false);
    expect(isCalendarDate('2026-1-1')).toBe(false);
    expect(isCalendarDate('2026-01-01T00:00:00Z')).toBe(false);
  });

  it('bounds flight dates to 1970…current year + 2', () => {
    expect(isFlightDate('1969-12-31', NOW)).toBe(false);
    expect(isFlightDate('1970-01-01', NOW)).toBe(true);
    expect(isFlightDate('2028-06-15', NOW)).toBe(true);
    expect(isFlightDate('2029-06-15', NOW)).toBe(false);
  });

  it('accepts HH:MM on a 24-hour clock', () => {
    expect(isTime('00:00')).toBe(true);
    expect(isTime('23:59')).toBe(true);
    for (const bad of ['24:00', '12:60', '9:05', '12:5', '']) expect(isTime(bad)).toBe(false);
  });

  it('accepts 3 uppercase letters and canonical UUIDs', () => {
    expect(isIata('CDG')).toBe(true);
    expect(isIata('cdg')).toBe(false);
    expect(isIata('CDG1')).toBe(false);
    expect(isUuid(UUID)).toBe(true);
    expect(isUuid(`${UUID}-extra`)).toBe(false);
    expect(isUuid('not-a-uuid')).toBe(false);
  });
});

describe('parseOptionalMeta', () => {
  it('treats undefined, null and blank strings as null', () => {
    expect(parseOptionalMeta(undefined, 'terminal')).toEqual({ ok: true, value: null });
    expect(parseOptionalMeta(null, 'gate')).toEqual({ ok: true, value: null });
    expect(parseOptionalMeta('   ', 'aircraft')).toEqual({ ok: true, value: null });
  });

  it('normalizes valid terminal, gate, registration and aircraft strings', () => {
    expect(parseOptionalMeta(' 2e ', 'terminal')).toEqual({ ok: true, value: '2E' });
    expect(parseOptionalMeta('k42', 'gate')).toEqual({ ok: true, value: 'K42' });
    expect(parseOptionalMeta(' f-htya ', 'registration')).toEqual({ ok: true, value: 'F-HTYA' });
    expect(parseOptionalMeta('  Airbus   A350-900 ', 'aircraft')).toEqual({ ok: true, value: 'Airbus A350-900' });
  });

  it('rejects non-strings, invalid characters and overly long values', () => {
    expect(parseOptionalMeta(123, 'terminal')).toEqual({ ok: false });
    expect(parseOptionalMeta('A'.repeat(17), 'gate')).toEqual({ ok: false });
    expect(parseOptionalMeta('F', 'registration')).toEqual({ ok: false });
    expect(parseOptionalMeta('F HTYA', 'registration')).toEqual({ ok: false });
    expect(parseOptionalMeta('Airbus <script>', 'aircraft')).toEqual({ ok: false });
    expect(parseOptionalMeta('A'.repeat(41), 'aircraft')).toEqual({ ok: false });
  });
});
