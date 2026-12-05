import type { Flight } from '../shared/flights.ts';
import { BCP47_BY_LOCALE, getMessages, type Locale } from '../shared/i18n/index.ts';
import { localTime, offsetMinutes } from '../shared/time.ts';
import type { WeatherObs } from '../shared/weather.ts';
import { getActiveLocale } from './locale.ts';

const dateHeadingFmts: Record<Locale, Intl.DateTimeFormat> = {
  fr: new Intl.DateTimeFormat(BCP47_BY_LOCALE.fr, { weekday: 'short', day: 'numeric', month: 'long', timeZone: 'UTC' }),
  es: new Intl.DateTimeFormat(BCP47_BY_LOCALE.es, { weekday: 'short', day: 'numeric', month: 'long', timeZone: 'UTC' }),
};

const issueDateFmts: Record<Locale, Intl.DateTimeFormat> = {
  fr: new Intl.DateTimeFormat(BCP47_BY_LOCALE.fr, { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }),
  es: new Intl.DateTimeFormat(BCP47_BY_LOCALE.es, { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }),
};

const numberFmts: Record<Locale, Intl.NumberFormat> = {
  fr: new Intl.NumberFormat(BCP47_BY_LOCALE.fr),
  es: new Intl.NumberFormat(BCP47_BY_LOCALE.es),
};

const earthLapFmts: Record<Locale, Intl.NumberFormat> = {
  fr: new Intl.NumberFormat(BCP47_BY_LOCALE.fr, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
  es: new Intl.NumberFormat(BCP47_BY_LOCALE.es, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
};

const clockFmts: Record<Locale, Intl.DateTimeFormat> = {
  fr: new Intl.DateTimeFormat(BCP47_BY_LOCALE.fr, { hour: '2-digit', minute: '2-digit' }),
  es: new Intl.DateTimeFormat(BCP47_BY_LOCALE.es, { hour: '2-digit', minute: '2-digit' }),
};

export function formatLocalDateHeading(isoDate: string, locale: Locale = getActiveLocale()): string {
  const ms = Date.parse(`${isoDate}T12:00:00Z`);
  if (Number.isNaN(ms)) return isoDate;
  return dateHeadingFmts[locale].format(ms);
}

/** Date d'émission du passeport (jour local AAAA-MM-JJ du premier vol), en majuscules comme sur un document (« 10 MARS 2026 »). */
export function formatIssueDate(isoDate: string, locale: Locale = getActiveLocale()): string {
  const ms = Date.parse(`${isoDate}T12:00:00Z`);
  if (Number.isNaN(ms)) return isoDate;
  return issueDateFmts[locale].format(ms).toLocaleUpperCase(BCP47_BY_LOCALE[locale]);
}

export function formatFlightTime(isoUtc: string, tz: string): string {
  return localTime(Date.parse(isoUtc), tz);
}

export function formatDurationMs(ms: number, locale: Locale = getActiveLocale()): string {
  const totalMin = Math.max(0, Math.round(ms / 60_000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return getMessages(locale).format.duration(h, m);
}

export function formatDistanceKm(km: number, locale: Locale = getActiveLocale()): string {
  return `${numberFmts[locale].format(Math.round(km))} km`;
}

export function formatEarthLaps(laps: number, locale: Locale = getActiveLocale()): string {
  const safe = Number.isFinite(laps) && laps > 0 ? laps : 0;
  const formatted = earthLapFmts[locale].format(safe);
  const plural = locale === 'fr' ? safe >= 2 : Math.abs(safe - 1) > 0.005;
  return getMessages(locale).passport.earthLaps(formatted, plural);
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

export function flightStatusDisplay(
  flight: Flight,
  locale: Locale = getActiveLocale(),
): { label: string; tone: StatusTone } {
  const status = getMessages(locale).flights.status;
  if (flight.status === 'cancelled') {
    return { label: status.cancelled, tone: 'cancelled' };
  }
  if (flight.status === 'diverted') {
    const label = flight.divertedTo ? status.diverted(flight.divertedTo.iata) : status.divertedGeneric;
    return { label, tone: 'delayed' };
  }
  if (flight.delayMinutes >= 15) {
    return { label: status.delayed(flight.delayMinutes), tone: 'delayed' };
  }
  if (flight.status === 'active') {
    return { label: status.active, tone: 'ontime' };
  }
  if (flight.status === 'landed') {
    return { label: status.landed, tone: 'neutral' };
  }
  return { label: status.scheduled, tone: 'ontime' };
}

/** Time of day on the device clock ("14:32"), for "updated at" labels. */
export function formatClockTime(ms: number, locale: Locale = getActiveLocale()): string {
  return Number.isFinite(ms) ? clockFmts[locale].format(ms) : '—';
}

export function formatAltitudeFt(ft: number, locale: Locale = getActiveLocale()): string {
  return `${numberFmts[locale].format(Math.round(ft))} ft`;
}

export function formatSpeedKt(kt: number, locale: Locale = getActiveLocale()): string {
  return getMessages(locale).format.speedKt(numberFmts[locale].format(Math.round(kt)));
}

/** Delay in minutes for the sheet: "À l'heure", "+25 min", "−5 min". */
export function formatDelay(min: number, locale: Locale = getActiveLocale()): string {
  const f = getMessages(locale).globe.flight;
  return min === 0 ? f.onTime : f.delayValue(min);
}

/** Note under the sheet when the position is live: ADS-B from adsb.lol, or the demo provider's simulation. */
export function liveNote(source: 'fake' | 'adsblol', locale: Locale = getActiveLocale()): string {
  const f = getMessages(locale).globe.flight;
  return source === 'fake' ? f.liveNoteFake : f.liveNote;
}

/** One compact line: conditions, wind, temperature ("Pluie · vent 270° 12 kt, raf. 21 · 18 °C"). */
export function formatWeather(w: WeatherObs, locale: Locale = getActiveLocale()): string {
  const w8 = getMessages(locale).globe.weather;
  const conditions = w.phenomenon ? w8.phenomenon[w.phenomenon] : w.sky ? w8.sky[w.sky] : null;
  const wind = w.windKt === null ? null : w.windKt === 0 ? w8.calm : w8.wind(w.windDirDeg, w.windKt, w.gustKt);
  const temp = w.tempC === null ? null : w8.temperature(w.tempC);
  return [conditions, wind, temp].filter((part): part is string => part !== null).join(' · ');
}

/** "14:50" of the METAR observation time, UTC. */
export function formatObservedUtc(iso: string): string {
  return iso.slice(11, 16);
}
