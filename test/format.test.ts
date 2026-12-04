import { describe, expect, it } from 'vitest';
import type { WeatherObs } from '../src/shared/weather.ts';
import {
  formatAltitudeFt,
  formatClockTime,
  formatDelay,
  formatObservedUtc,
  formatWeather,
  liveNote,
} from '../src/web/format.ts';

const obs = (o: Partial<WeatherObs>): WeatherObs => ({
  icao: 'KJFK',
  observedAt: '2026-06-15T14:50:00.000Z',
  tempC: 18.4,
  windDirDeg: 270,
  windKt: 12,
  gustKt: null,
  sky: 'broken',
  phenomenon: null,
  category: 'VFR',
  ...o,
});

describe('formatWeather', () => {
  it('shows conditions, wind and temperature on one line', () => {
    expect(formatWeather(obs({}))).toBe('Très nuageux · vent 270° 12 kt · 18 °C');
    expect(formatWeather(obs({ phenomenon: 'rain', gustKt: 21.2, windDirDeg: 90 }))).toBe(
      'Pluie · vent 090° 12 kt, raf. 21 · 18 °C',
    );
  });

  it('copes with missing values, calm and variable wind', () => {
    expect(formatWeather(obs({ windKt: 0, windDirDeg: null, tempC: -3.6, sky: 'clear' }))).toBe(
      'Ciel dégagé · vent calme · −4 °C',
    );
    expect(formatWeather(obs({ windDirDeg: null, windKt: 4, sky: null }))).toBe('vent variable 4 kt · 18 °C');
    expect(formatWeather(obs({ windKt: null, tempC: -0.4, sky: 'overcast' }))).toBe('Couvert · 0 °C');
    expect(formatWeather(obs({ windKt: null, tempC: null, sky: null }))).toBe('');
  });
});

describe('liveNote', () => {
  it('names adsb.lol for ADS-B positions and says simulated for the demo provider', () => {
    expect(liveNote('adsblol')).toContain('adsb.lol');
    expect(liveNote('fake')).toContain('simulée');
    expect(liveNote('fake')).not.toContain('adsb.lol');
  });
});

describe('sheet formatters', () => {
  it('formats delay, altitude, clock and METAR time', () => {
    expect(formatDelay(25)).toBe('+25 min');
    expect(formatDelay(-5)).toBe('−5 min');
    expect(formatDelay(0)).toBe('À l’heure');
    expect(formatAltitudeFt(36_000.4)).toMatch(/^36\s000 ft$/u);
    expect(formatClockTime(Date.UTC(2026, 5, 15, 12, 5))).toMatch(/^\d{2}:\d{2}$/);
    expect(formatClockTime(Number.NaN)).toBe('—');
    expect(formatObservedUtc('2026-06-15T14:50:00.000Z')).toBe('14:50');
  });
});
