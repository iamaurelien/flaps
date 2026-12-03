import type { Flight } from '../shared/flights.ts';
import { fr } from '../shared/i18n/fr.ts';
import { localTime, offsetMinutes } from '../shared/time.ts';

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
