import type { Flight } from '../shared/flights.ts';
import { fr } from '../shared/i18n/fr.ts';
import { localTime, offsetMinutes } from '../shared/time.ts';
import type { WeatherObs } from '../shared/weather.ts';

const dateHeadingFmt = new Intl.DateTimeFormat('fr-FR', {
  weekday: 'short',
  day: 'numeric',
  month: 'long',
  timeZone: 'UTC',
});

const numberFmt = new Intl.NumberFormat('fr-FR');

export function formatLocalDateHeading(isoDate: string): string {
  const ms = Date.parse(`${isoDate}T12:00:00Z`);
  if (Number.isNaN(ms)) return isoDate;
  return dateHeadingFmt.format(ms);
}

export function formatFlightTime(isoUtc: string, tz: string): string {
  return localTime(Date.parse(isoUtc), tz);
}

export function formatDurationMs(ms: number): string {
  const totalMin = Math.max(0, Math.round(ms / 60_000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return `${h} h ${String(m).padStart(2, '0')}`;
}

export function formatDistanceKm(km: number): string {
  return `${numberFmt.format(Math.round(km))} km`;
}

export function formatUtcOffset(ms: number, tz: string): string {
  const mins = offsetMinutes(ms, tz);
  const sign = mins >= 0 ? '+' : '−';
  const abs = Math.abs(mins);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return m === 0 ? `UTC${sign}${h}` : `UTC${sign}${h}:${String(m).padStart(2, '0')}`;
}

export function formatDayOffsetBadge(offset: number): string {
  if (offset > 0) return `+${offset}`;
  if (offset < 0) return `−${Math.abs(offset)}`;
  return '';
}

export type StatusTone = 'ontime' | 'delayed' | 'cancelled' | 'neutral';

export function flightStatusDisplay(flight: Flight): { label: string; tone: StatusTone } {
  if (flight.status === 'cancelled') {
    return { label: fr.flights.status.cancelled, tone: 'cancelled' };
  }
  if (flight.status === 'diverted') {
    const label = flight.divertedTo
      ? fr.flights.status.diverted(flight.divertedTo.iata)
      : fr.flights.status.divertedGeneric;
    return { label, tone: 'delayed' };
  }
  if (flight.delayMinutes >= 15) {
    return { label: fr.flights.status.delayed(flight.delayMinutes), tone: 'delayed' };
  }
  if (flight.status === 'active') {
    return { label: fr.flights.status.active, tone: 'ontime' };
  }
  if (flight.status === 'landed') {
    return { label: fr.flights.status.landed, tone: 'neutral' };
  }
  return { label: fr.flights.status.scheduled, tone: 'ontime' };
}

const clockFmt = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' });

/** Time of day on the device clock ("14:32"), for "updated at" labels. */
export function formatClockTime(ms: number): string {
  return Number.isFinite(ms) ? clockFmt.format(ms) : '—';
}

export function formatAltitudeFt(ft: number): string {
  return `${numberFmt.format(Math.round(ft))} ft`;
}

/** Delay in minutes for the sheet: "À l'heure", "+25 min", "−5 min". */
export function formatDelay(min: number): string {
  return min === 0 ? fr.globe.flight.onTime : fr.globe.flight.delayValue(min);
}

/** Note under the sheet when the position is live: ADS-B from adsb.lol, or the demo provider's simulation. */
export function liveNote(source: 'fake' | 'adsblol'): string {
  return source === 'fake' ? fr.globe.flight.liveNoteFake : fr.globe.flight.liveNote;
}

/** One compact line: conditions, wind, temperature ("Pluie · vent 270° 12 kt, raf. 21 · 18 °C"). */
export function formatWeather(w: WeatherObs): string {
  const w8 = fr.globe.weather;
  const conditions = w.phenomenon ? w8.phenomenon[w.phenomenon] : w.sky ? w8.sky[w.sky] : null;
  const wind = w.windKt === null ? null : w.windKt === 0 ? w8.calm : w8.wind(w.windDirDeg, w.windKt, w.gustKt);
  const temp = w.tempC === null ? null : w8.temperature(w.tempC);
  return [conditions, wind, temp].filter((part): part is string => part !== null).join(' · ');
}

/** "14:50" of the METAR observation time, UTC. */
export function formatObservedUtc(iso: string): string {
  return iso.slice(11, 16);
}
