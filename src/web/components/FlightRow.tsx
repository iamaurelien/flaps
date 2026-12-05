import { useState } from 'preact/hooks';
import type { Flight } from '../../shared/flights.ts';
import {
  flightStatusDisplay,
  formatDayOffsetBadge,
  formatDistanceKm,
  formatDurationMs,
  formatFlightTime,
} from '../format.ts';
import { useLocale } from '../locale.ts';
import { FlightPlaneIcon, TrashIcon } from './Icons.tsx';

export interface FlightRowProps {
  flight: Flight;
  /** Without `onDelete` the row is read-only (no delete button), e.g. in the globe trip list. */
  onDelete?: (id: string) => Promise<void>;
  deleting?: boolean;
  /** When set, renders an interactive button (e.g. picking a flight from the globe trips sheet). */
  onSelect?: (flight: Flight) => void;
}

export function FlightRow({ flight, onDelete, deleting = false, onSelect }: FlightRowProps) {
  const { locale, m } = useLocale();
  const [confirming, setConfirming] = useState(false);
  const depTime = formatFlightTime(flight.scheduledDeparture, flight.origin.tz);
  const arrTime = formatFlightTime(flight.scheduledArrival, flight.destination.tz);
  const status = flightStatusDisplay(flight, locale);
  const offsetText = formatDayOffsetBadge(flight.arrivalDayOffset);
  const offsetLabel = m.flights.dayOffsetLabel(flight.arrivalDayOffset);
  const isCancelled = flight.status === 'cancelled';
  const durationMs = Date.parse(flight.scheduledArrival) - Date.parse(flight.scheduledDeparture);

  const head = (
    <div class="flight-row-head">
      <span class="flight-number mono" translate={false}>
        {flight.flightNumber}
      </span>
      {flight.airline.name && <span class="flight-airline">{flight.airline.name}</span>}
    </div>
  );

  const primary = (
    <div class="flight-row-primary">
      <span class="flight-iata-pair mono" translate={false}>
        <span>{flight.origin.iata}</span>
        <FlightPlaneIcon />
        <span class="sr-only">→</span>
        <span>{flight.destination.iata}</span>
      </span>
      <span class={`flight-times mono${isCancelled ? ' flight-times--cancelled' : ''}`} translate={false}>
        {depTime}
        <span class="flight-times-sep" aria-hidden="true">
          –
        </span>
        {arrTime}
        {offsetText && (
          <sup class="day-offset">
            <span aria-hidden="true">{offsetText}</span>
            <span class="sr-only"> ({offsetLabel})</span>
          </sup>
        )}
      </span>
    </div>
  );

  const secondary = (
    <div class="flight-row-sub">
      <span class="flight-meta mono" translate={false}>
        {formatDurationMs(durationMs, locale)} · {formatDistanceKm(flight.distanceKm, locale)}
      </span>
      <span class={`status-pill status-pill--${status.tone}`}>
        <span class="status-dot" aria-hidden="true" />
        <span>{status.label}</span>
      </span>
    </div>
  );

  if (onSelect && !onDelete) {
    return (
      <li class="flight-row flight-row--selectable" id={`flight-${flight.id}`} tabIndex={-1}>
        <button type="button" class="flight-row-main flight-row-main--card" onClick={() => onSelect(flight)}>
          {head}
          {primary}
          {secondary}
        </button>
      </li>
    );
  }

  return (
    <li class="flight-row" id={`flight-${flight.id}`} tabIndex={-1}>
      <div class="flight-row-top">
        {onSelect ? (
          <button type="button" class="flight-row-main" onClick={() => onSelect(flight)}>
            {head}
          </button>
        ) : (
          <div class="flight-row-main">{head}</div>
        )}

        {onDelete && (
          <div class="flight-row-actions">
            {confirming ? (
              <div class="flight-row-confirm">
                <button
                  type="button"
                  class="btn-inline btn-inline--danger"
                  disabled={deleting}
                  onClick={async () => {
                    await onDelete(flight.id);
                    setConfirming(false);
                  }}
                >
                  {m.flights.deleteConfirm}
                </button>
                <button type="button" class="btn-inline" disabled={deleting} onClick={() => setConfirming(false)}>
                  {m.flights.deleteCancel}
                </button>
              </div>
            ) : (
              <button
                type="button"
                class="icon-btn"
                aria-label={m.flights.deleteButton(flight.flightNumber)}
                disabled={deleting}
                onClick={() => setConfirming(true)}
              >
                <TrashIcon />
              </button>
            )}
          </div>
        )}
      </div>

      {primary}
      {secondary}
    </li>
  );
}
