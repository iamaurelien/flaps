import { useState } from 'preact/hooks';
import type { Flight } from '../../shared/flights.ts';
import { fr } from '../../shared/i18n/fr.ts';
import {
  flightStatusDisplay,
  formatDayOffsetBadge,
  formatDistanceKm,
  formatDurationMs,
  formatFlightTime,
} from '../format.ts';
import { TrashIcon } from './Icons.tsx';
import { SplitFlap } from './SplitFlap.tsx';

export interface FlightRowProps {
  flight: Flight;
  /** Without `onDelete` the row is read-only (no delete button), e.g. in the globe trip list. */
  onDelete?: (id: string) => Promise<void>;
  deleting?: boolean;
  /** Called on activation of the row link; the detail view does not exist yet, so nothing navigates. */
  onSelect?: (flight: Flight) => void;
}

export function FlightRow({ flight, onDelete, deleting = false, onSelect }: FlightRowProps) {
  const [confirming, setConfirming] = useState(false);
  const depTime = formatFlightTime(flight.scheduledDeparture, flight.origin.tz);
  const arrTime = formatFlightTime(flight.scheduledArrival, flight.destination.tz);
  const status = flightStatusDisplay(flight);
  const offsetText = formatDayOffsetBadge(flight.arrivalDayOffset);
  const offsetLabel = fr.flights.dayOffsetLabel(flight.arrivalDayOffset);
  const isCancelled = flight.status === 'cancelled';
  const durationMs = Date.parse(flight.scheduledArrival) - Date.parse(flight.scheduledDeparture);
  const destIata = flight.divertedTo?.iata ?? flight.destination.iata;

  return (
    <li class="flight-row" id={`flight-${flight.id}`} tabIndex={-1}>
      <div class="flight-row-top">
        <a
          href={`#/flights/${flight.id}`}
          class="flight-row-main"
          onClick={(e) => {
            // Detail view arrives in J4; keep row focusable and navigable without jumping away.
            e.preventDefault();
            onSelect?.(flight);
          }}
        >
          <SplitFlap value={destIata} length={3} size="sm" label={destIata} class="flight-row-flap" />
          <div class="flight-row-ident">
            <span class="flight-number mono" translate={false}>
              {flight.flightNumber}
            </span>
            <span class="flight-route mono" translate={false}>
              {flight.origin.iata} → {flight.destination.iata} · {formatDurationMs(durationMs)} ·{' '}
              {formatDistanceKm(flight.distanceKm)}
            </span>
          </div>
        </a>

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
                  {fr.flights.deleteConfirm}
                </button>
                <button type="button" class="btn-inline" disabled={deleting} onClick={() => setConfirming(false)}>
                  {fr.flights.deleteCancel}
                </button>
              </div>
            ) : (
              <button
                type="button"
                class="icon-btn"
                aria-label={fr.flights.deleteButton(flight.flightNumber)}
                disabled={deleting}
                onClick={() => setConfirming(true)}
              >
                <TrashIcon />
              </button>
            )}
          </div>
        )}
      </div>

      <div class="flight-row-sub">
        <span class={`flight-times mono${isCancelled ? ' flight-times--cancelled' : ''}`} translate={false}>
          {depTime} – {arrTime}
          {offsetText && (
            <sup class="day-offset">
              <span aria-hidden="true">{offsetText}</span>
              <span class="sr-only"> ({offsetLabel})</span>
            </sup>
          )}
        </span>
        <span class={`status-pill status-pill--${status.tone}`}>
          <span class="status-dot" aria-hidden="true" />
          <span>{status.label}</span>
        </span>
      </div>
    </li>
  );
}
