import { describe, expect, it } from 'vitest';
import type { WeatherObs } from '../src/shared/weather.ts';
import {
  flightStatusDisplay,
  formatAltitudeFt,
  formatClockTime,
  formatDelay,
  formatDistanceKm,
  formatDurationMs,
  formatIssueDate,
  formatLocalDateHeading,
  formatObservedUtc,
  formatSpeedKt,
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
    expect(formatSpeedKt(485, 'fr')).toBe('485 kt');
  });

  it('localizes dates, numbers, durations, weather and statuses in Spanish', () => {
    expect(formatLocalDateHeading('2026-06-15', 'es')).toMatch(/junio/i);
    expect(formatDurationMs(8 * 3_600_000 + 5 * 60_000, 'es')).toBe('8 h 05 min');
    expect(formatDistanceKm(5834, 'es')).toMatch(/^5[.\s]?834 km$/);
    expect(formatAltitudeFt(36_000, 'es')).toMatch(/^36[.\s]?000 ft$/);
    expect(formatDelay(0, 'es')).toBe('A tiempo');
    expect(liveNote('adsblol', 'es')).toContain('adsb.lol');
    expect(liveNote('fake', 'es')).toContain('simulada');
    expect(formatWeather(obs({ phenomenon: 'rain', gustKt: 21.2, windDirDeg: 90 }), 'es')).toBe(
      'Lluvia · viento 090° 12 kt, rach. 21 · 18 °C',
    );
    expect(
      flightStatusDisplay(
        {
          id: '1',
          flightNumber: 'IB6251',
          flightDate: '2026-06-15',
          airline: { iata: 'IB', name: 'Iberia' },
          origin: {
            iata: 'MAD',
            icao: 'LEMD',
            name: 'Barajas',
            city: 'Madrid',
            country: 'ES',
            lat: 40.47,
            lon: -3.56,
            tz: 'Europe/Madrid',
          },
          destination: {
            iata: 'JFK',
            icao: 'KJFK',
            name: 'JFK',
            city: 'New York',
            country: 'US',
            lat: 40.64,
            lon: -73.78,
            tz: 'America/New_York',
          },
          divertedTo: null,
          scheduledDeparture: '2026-06-15T10:00:00Z',
          scheduledArrival: '2026-06-15T18:00:00Z',
          actualDeparture: null,
          actualArrival: null,
          arrivalDayOffset: 0,
          distanceKm: 5761,
          status: 'scheduled',
          delayMinutes: 25,
          tripId: null,
          source: 'manual',
          live: null,
        },
        'es',
      ),
    ).toEqual({ label: 'Retraso +25 min', tone: 'delayed' });
  });
});

describe('formatIssueDate', () => {
  it('formate le jour local AAAA-MM-JJ en majuscules, selon la langue', () => {
    expect(formatIssueDate('2026-03-10', 'fr')).toBe('10 MARS 2026');
    expect(formatIssueDate('2026-03-10', 'es')).toMatch(/^10 MAR\.? 2026$/);
  });
  it('ne décale pas le jour (1er janvier reste 1er janvier, aucun passage par un fuseau)', () => {
    expect(formatIssueDate('2026-01-01', 'fr')).toMatch(/^01 JANV\.? 2026$/);
    expect(formatIssueDate('2025-12-31', 'fr')).toMatch(/^31 DÉC\.? 2025$/);
  });
  it('renvoie la chaîne telle quelle si elle n’est pas une date', () => {
    expect(formatIssueDate('n/a', 'fr')).toBe('n/a');
  });
});
