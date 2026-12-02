import { describe, expect, it } from 'vitest';
import {
  calendarDayOffset,
  inferArrival,
  isValidTimeZone,
  localDate,
  localTime,
  offsetMinutes,
  zonedToUtc,
} from './time.ts';

const z = (date: string, time: string, tz: string) => zonedToUtc(date, time, tz);
const utc = (...parts: number[]) => Date.UTC(...(parts as [number, number, number, number, number]));

describe('zonedToUtc', () => {
  it('resolves local times to UTC instants with 30 and 45-minute offsets', () => {
    expect(z('2026-06-15', '11:00', 'Europe/Paris')).toEqual({
      ok: true,
      utcMs: utc(2026, 5, 15, 9, 0),
      ambiguous: false,
    });
    expect(z('2026-06-15', '18:00', 'America/New_York')).toEqual({
      ok: true,
      utcMs: utc(2026, 5, 15, 22, 0),
      ambiguous: false,
    });
    expect(z('2026-06-15', '12:00', 'Asia/Kathmandu')).toMatchObject({ utcMs: utc(2026, 5, 15, 6, 15) });
    expect(z('2026-06-15', '12:00', 'Pacific/Chatham')).toMatchObject({ utcMs: utc(2026, 5, 14, 23, 15) });
    expect(z('2026-03-08', '02:30', 'America/Phoenix')).toEqual({
      ok: true,
      utcMs: utc(2026, 2, 8, 9, 30),
      ambiguous: false,
    });
  });

  it('rejects nonexistent local times in the DST gap', () => {
    expect(z('2026-03-29', '02:30', 'Europe/Paris')).toEqual({ ok: false, error: 'nonexistent_local_time' });
    expect(z('2026-03-08', '02:30', 'America/New_York')).toEqual({ ok: false, error: 'nonexistent_local_time' });
  });

  it('picks the earliest instant for ambiguous local times and flags them', () => {
    expect(z('2026-10-25', '02:30', 'Europe/Paris')).toEqual({
      ok: true,
      utcMs: utc(2026, 9, 25, 0, 30),
      ambiguous: true,
    });
    expect(z('2026-11-01', '01:30', 'America/New_York')).toEqual({
      ok: true,
      utcMs: utc(2026, 10, 1, 5, 30),
      ambiguous: true,
    });
    expect(z('2026-04-05', '02:30', 'Australia/Sydney')).toEqual({
      ok: true,
      utcMs: utc(2026, 3, 4, 15, 30),
      ambiguous: true,
    });
  });
});

describe('offsetMinutes, localDate, localTime', () => {
  it('follows DST of the zone, not the machine', () => {
    expect(offsetMinutes(utc(2026, 5, 15, 12), 'Europe/Paris')).toBe(120);
    expect(offsetMinutes(utc(2026, 0, 15, 12), 'Europe/Paris')).toBe(60);
    expect(offsetMinutes(utc(2026, 5, 15, 12), 'Pacific/Chatham')).toBe(765);
    expect(localDate(utc(2026, 5, 15, 22), 'Europe/Paris')).toBe('2026-06-16');
    expect(localTime(utc(2026, 5, 15, 22), 'Europe/Paris')).toBe('00:00');
  });

  it('counts calendar days across months and years', () => {
    expect(calendarDayOffset('2026-06-15', '2026-06-16')).toBe(1);
    expect(calendarDayOffset('2026-06-18', '2026-06-17')).toBe(-1);
    expect(calendarDayOffset('2026-06-30', '2026-07-01')).toBe(1);
    expect(calendarDayOffset('2026-12-31', '2027-01-01')).toBe(1);
  });

  it('validates IANA zone names', () => {
    expect(isValidTimeZone('Europe/Paris')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
  });
});

describe('inferArrival', () => {
  const ewrDep = utc(2026, 5, 15, 22);

  it('infers a next-day arrival (UA57 EWR→CDG)', () => {
    expect(inferArrival(ewrDep, '2026-06-15', '07:35', 'Europe/Paris')).toEqual({
      ok: true,
      utcMs: utc(2026, 5, 16, 5, 35),
      dayOffset: 1,
    });
  });

  it('infers a previous-day arrival across the date line (NZ10 AKL→HNL)', () => {
    expect(inferArrival(utc(2026, 5, 17, 12, 30), '2026-06-18', '11:10', 'Pacific/Honolulu')).toEqual({
      ok: true,
      utcMs: utc(2026, 5, 17, 21, 10),
      dayOffset: -1,
    });
  });

  it('keeps the exact UTC duration when a DST change happens mid-flight', () => {
    expect(inferArrival(utc(2026, 2, 28, 19), '2026-03-28', '08:00', 'Asia/Dubai')).toEqual({
      ok: true,
      utcMs: utc(2026, 2, 29, 4),
      dayOffset: 1,
    });
  });

  it('honours an explicit day offset and rejects impossible or nonexistent arrivals', () => {
    expect(inferArrival(ewrDep, '2026-06-15', '08:00', 'Europe/Paris', -1)).toEqual({
      ok: false,
      error: 'invalid_duration',
    });
    expect(inferArrival(ewrDep, '2026-06-15', '08:00', 'Europe/Paris', 1)).toMatchObject({ ok: true, dayOffset: 1 });
    expect(inferArrival(ewrDep, '2026-06-15', '19:00', 'Europe/Paris')).toMatchObject({ ok: true, dayOffset: 1 });
    expect(inferArrival(utc(2026, 2, 28, 19), '2026-03-28', '02:30', 'Europe/Paris', 1)).toEqual({
      ok: false,
      error: 'nonexistent_local_time',
    });
    expect(inferArrival(utc(2026, 2, 28, 19), '2026-03-28', '02:30', 'Europe/Paris')).toEqual({
      ok: false,
      error: 'invalid_duration',
    });
  });
});
