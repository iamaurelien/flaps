import { memo } from 'preact/compat';
import { useEffect, useState } from 'preact/hooks';
import { computeFlightProgress, formatProgressPercent } from '../../shared/flightProgress.ts';
import type { Flight } from '../../shared/flights.ts';
import { fr } from '../../shared/i18n/fr.ts';
import type { SheetSnap } from '../../shared/sheetSnap.ts';
import { BottomSheet } from '../components/BottomSheet.tsx';
import { SplitFlap } from '../components/SplitFlap.tsx';
import {
  flightStatusDisplay,
  formatDayOffsetBadge,
  formatDistanceKm,
  formatDurationMs,
  formatFlightTime,
  formatUtcOffset,
} from '../format.ts';

const REFRESH_MS = 30_000;

export interface FlightSheetProps {
  flight: Flight;
  snap: SheetSnap;
  onSnapChange: (snap: SheetSnap) => void;
  onClose: () => void;
  now?: () => number;
}

const wallClock = () => Date.now();

/** Current time, refreshed every 30 s only while `live` (the flight can still move); frozen otherwise. */
function useNow(now: () => number, live: boolean): number {
  const [value, setValue] = useState(now);
  useEffect(() => {
    setValue(now());
    if (!live) return;
    const id = window.setInterval(() => !document.hidden && setValue(now()), REFRESH_MS);
    return () => window.clearInterval(id);
  }, [now, live]);
  return value;
}

const NO_VALUE = '—';

/** Local time of a timestamp, or a dash when it is missing or invalid (never throws). */
function timeAt(ms: number, tz: string): string {
  return Number.isFinite(ms) ? formatFlightTime(new Date(ms).toISOString(), tz) : NO_VALUE;
}

function offsetAt(ms: number, tz: string): string {
  return Number.isFinite(ms) ? formatUtcOffset(ms, tz) : NO_VALUE;
}

function timeLeftLabel(phase: 'before' | 'airborne' | 'after', arrivalMs: number, nowMs: number): string {
  if (phase === 'before') return fr.globe.flight.notStarted;
  if (phase === 'after') return fr.globe.flight.landed;
  return formatDurationMs(arrivalMs - nowMs);
}

/** Details of the open detent. Memoized: toggling the detent re-renders the sheet, not these rows. */
const FlightDetails = memo(function FlightDetails({ flight, nowMs }: { flight: Flight; nowMs: number }) {
  const progress = computeFlightProgress(flight, nowMs);
  const end = flight.divertedTo ?? flight.destination;
  const offsetText = formatDayOffsetBadge(flight.arrivalDayOffset);
  const cancelled = flight.status === 'cancelled';
  const distanceLine =
    progress.phase === 'airborne'
      ? fr.globe.flight.distanceFlown(formatDistanceKm(progress.flownKm), formatDistanceKm(progress.remainingKm))
      : fr.globe.flight.distanceTotal(formatDistanceKm(progress.totalKm));
  return (
    <>
      <dl class="flight-sheet-grid">
        <div class="flight-sheet-leg">
          <dt>{fr.globe.flight.departure}</dt>
          <dd>
            <SplitFlap value={flight.origin.iata} length={3} size="md" label={flight.origin.iata} />
            <span class="flight-sheet-time mono" translate={false}>
              {timeAt(progress.departureMs, flight.origin.tz)}
            </span>
            <span class="flight-sheet-place">
              {flight.origin.city} · {offsetAt(progress.departureMs, flight.origin.tz)}
            </span>
          </dd>
        </div>
        <div class="flight-sheet-leg">
          <dt>{fr.globe.flight.arrival}</dt>
          <dd>
            <SplitFlap value={end.iata} length={3} size="md" label={end.iata} />
            <span class="flight-sheet-time mono" translate={false}>
              {timeAt(progress.arrivalMs, end.tz)}
              {offsetText && (
                <sup class="day-offset">
                  <span aria-hidden="true">{offsetText}</span>
                  <span class="sr-only"> ({fr.flights.dayOffsetLabel(flight.arrivalDayOffset)})</span>
                </sup>
              )}
            </span>
            <span class="flight-sheet-place">
              {end.city} · {offsetAt(progress.arrivalMs, end.tz)}
            </span>
          </dd>
        </div>
      </dl>
      {!cancelled && (
        <dl class="flight-sheet-facts">
          <div>
            <dt>{fr.globe.flight.distance}</dt>
            <dd class="mono" translate={false}>
              {distanceLine}
            </dd>
          </div>
          <div>
            <dt>{fr.globe.flight.timeLeft}</dt>
            <dd class="mono" translate={false}>
              {timeLeftLabel(progress.phase, progress.arrivalMs, nowMs)}
            </dd>
          </div>
        </dl>
      )}
      <p class="body-muted flight-sheet-note">{fr.globe.flight.estimateNote}</p>
    </>
  );
});

export function FlightSheet({ flight, snap, onSnapChange, onClose, now = wallClock }: FlightSheetProps) {
  const live = flight.status !== 'cancelled' && flight.status !== 'landed' && flight.status !== 'diverted';
  const nowMs = useNow(now, live);
  const progress = computeFlightProgress(flight, nowMs);
  const status = flightStatusDisplay(flight);
  const end = flight.divertedTo ?? flight.destination;
  const percent = formatProgressPercent(progress.fraction);
  const cancelled = flight.status === 'cancelled';
  return (
    <BottomSheet
      titleId="flight-sheet-title"
      focusKey={flight.id}
      snap={snap}
      onSnapChange={onSnapChange}
      onClose={onClose}
      title={<SplitFlap value={flight.flightNumber} size="sm" label={flight.flightNumber} />}
      headerExtra={
        <span class={`status-pill status-pill--${status.tone}`}>
          <span class="status-dot" aria-hidden="true" />
          <span>{status.label}</span>
        </span>
      }
      preview={
        <div class="flight-sheet-preview" data-progress={progress.fraction.toFixed(4)}>
          <div class="flight-sheet-route mono" translate={false}>
            <span>{flight.origin.iata}</span>
            <div
              class="progress"
              role="progressbar"
              aria-label={fr.globe.flight.progressLabel}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(progress.fraction * 100)}
              aria-valuetext={cancelled ? status.label : `${percent}, ${fr.globe.flight.estimatedPosition}`}
            >
              <div class="progress-fill" style={{ transform: `scaleX(${progress.fraction})` }} />
            </div>
            <span>{end.iata}</span>
          </div>
          {cancelled ? null : (
            <p class="flight-sheet-estimate">
              <span class="mono flight-sheet-percent" data-testid="flight-progress" translate={false}>
                {percent}
              </span>
              {' · '}
              {fr.globe.flight.estimatedPosition}
            </p>
          )}
        </div>
      }
    >
      <FlightDetails flight={flight} nowMs={nowMs} />
    </BottomSheet>
  );
}
