import { useRef, useState } from 'preact/hooks';
import { computeFlightProgress, formatProgressPercent, withLivePosition } from '../../shared/flightProgress.ts';
import { airlineBadgeTone, airlineMonogram, type Flight, flightCardState } from '../../shared/flights.ts';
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
  /** Reference clock for active progress bar & state classification (defaults to current time). */
  nowMs?: number;
  /** Without `onDelete` the row is read-only (no swipe/delete action), e.g. in the globe trip list. */
  onDelete?: (flight: Flight) => void;
  /** When set, renders an interactive button (e.g. picking a flight from the globe trips sheet). */
  onSelect?: (flight: Flight) => void;
}

const SWIPE_OPEN_PX = 88;
const SWIPE_COMMIT_PX = 128;
const SWIPE_MAX_PX = 156;

export function FlightRow({ flight, nowMs = Date.now(), onDelete, onSelect }: FlightRowProps) {
  const { locale, m } = useLocale();
  const [swipeX, setSwipeX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const gestureRef = useRef<{
    id: number;
    startX: number;
    startY: number;
    baseX: number;
    locked: 'x' | 'y' | null;
    moved: boolean;
  } | null>(null);

  const depTime = formatFlightTime(flight.scheduledDeparture, flight.origin.tz);
  const arrTime = formatFlightTime(flight.scheduledArrival, flight.destination.tz);
  const status = flightStatusDisplay(flight, locale);
  const offsetText = formatDayOffsetBadge(flight.arrivalDayOffset);
  const offsetLabel = m.flights.dayOffsetLabel(flight.arrivalDayOffset);
  const isCancelled = flight.status === 'cancelled';
  const durationMs = Date.parse(flight.scheduledArrival) - Date.parse(flight.scheduledDeparture);

  const estProgress = computeFlightProgress(flight, nowMs);
  const progress = withLivePosition(flight, estProgress, nowMs);
  const cardState = flightCardState(flight, progress.phase, nowMs);
  const monogram = airlineMonogram(flight.flightNumber, flight.airline.iata);
  const tone = airlineBadgeTone(monogram);

  const depMeta = [
    flight.departureTerminal ? m.flights.terminalShort(flight.departureTerminal) : null,
    flight.departureGate ? m.flights.gateShort(flight.departureGate) : null,
  ].filter((part): part is string => Boolean(part));
  const metaItems = [depMeta.length > 0 ? depMeta.join(' · ') : null, flight.aircraftType || null].filter(
    (item): item is string => Boolean(item),
  );

  const percentText = formatProgressPercent(progress.fraction, locale);
  const clampedFraction = Math.min(1, Math.max(0, progress.fraction));

  const cardBody = (
    <div class="flight-row-body">
      <div class="flight-row-head">
        <span class="airline-badge mono" data-tone={tone} aria-hidden="true" translate={false}>
          {monogram}
        </span>
        <span class="flight-number mono" translate={false}>
          {flight.flightNumber}
        </span>
        {flight.airline.name && <span class="flight-airline">{flight.airline.name}</span>}
      </div>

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

      {cardState === 'active' && (
        <div class="flight-row-progress" role="img" aria-label={m.flights.liveProgress(percentText)}>
          <span class="flight-row-progress-track" aria-hidden="true">
            <span class="flight-row-progress-fill" style={{ transform: `scaleX(${clampedFraction.toFixed(4)})` }} />
          </span>
          <span
            class="flight-row-progress-carrier"
            aria-hidden="true"
            style={{ transform: `translateX(${(clampedFraction * 100).toFixed(2)}%)` }}
          >
            <span class="flight-row-progress-plane">
              <FlightPlaneIcon />
            </span>
          </span>
        </div>
      )}

      {metaItems.length > 0 && (
        <div class="flight-row-meta-chips">
          {metaItems.map((item) => (
            <span key={item} class="flight-meta-chip mono" translate={false}>
              {item}
            </span>
          ))}
        </div>
      )}

      <div class="flight-row-sub">
        <span class="flight-meta mono" translate={false}>
          {formatDurationMs(durationMs, locale)} · {formatDistanceKm(flight.distanceKm, locale)}
        </span>
        <span class={`status-pill status-pill--${status.tone}`}>
          <span class="status-dot" aria-hidden="true" />
          <span>{status.label}</span>
        </span>
      </div>
    </div>
  );

  if (onSelect && !onDelete) {
    return (
      <li class={`flight-row flight-row--selectable flight-row--${cardState}`} id={`flight-${flight.id}`} tabIndex={-1}>
        <button type="button" class="flight-row-main flight-row-main--card" onClick={() => onSelect(flight)}>
          {cardBody}
        </button>
      </li>
    );
  }

  function handlePointerDown(e: PointerEvent): void {
    if (!onDelete) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a')) return;
    gestureRef.current = {
      id: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      baseX: swipeX,
      locked: null,
      moved: false,
    };
  }

  function handlePointerMove(e: PointerEvent): void {
    const g = gestureRef.current;
    if (!g || g.id !== e.pointerId) return;
    const dx = e.clientX - g.startX;
    const dy = e.clientY - g.startY;
    if (g.locked === null) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
        g.locked = 'y';
        return;
      }
      if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) * 1.15) {
        g.locked = 'x';
        setDragging(true);
        try {
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        } catch {
          // Ignore if capture is not supported by synthetic events.
        }
      } else {
        return;
      }
    }
    if (g.locked !== 'x') return;
    g.moved = true;
    const raw = g.baseX + dx;
    let next = Math.min(0, raw);
    if (next < -SWIPE_OPEN_PX) {
      const over = -next - SWIPE_OPEN_PX;
      next = -(SWIPE_OPEN_PX + over * 0.55);
    }
    setSwipeX(Math.max(-SWIPE_MAX_PX, next));
  }

  function finishSwipe(e: PointerEvent): void {
    const g = gestureRef.current;
    if (!g || g.id !== e.pointerId) return;
    gestureRef.current = null;
    setDragging(false);
    if (g.locked !== 'x') {
      if (swipeX !== 0) setSwipeX(0);
      return;
    }
    if (swipeX <= -SWIPE_COMMIT_PX && onDelete) {
      setSwipeX(0);
      onDelete(flight);
      return;
    }
    setSwipeX(swipeX <= -SWIPE_OPEN_PX * 0.5 ? -SWIPE_OPEN_PX : 0);
  }

  const swipeRevealed = swipeX < -4;

  return (
    <li class={`flight-row flight-row--${cardState}`} id={`flight-${flight.id}`} tabIndex={-1}>
      {onDelete && swipeRevealed && (
        <div class="flight-row-swipe-bg">
          <button
            type="button"
            class="flight-row-swipe-action"
            aria-label={m.flights.deleteButton(flight.flightNumber)}
            onClick={() => {
              setSwipeX(0);
              onDelete(flight);
            }}
          >
            <TrashIcon />
            <span>{m.flights.deleteShort}</span>
          </button>
        </div>
      )}

      <div
        class={`flight-row-surface${dragging ? ' flight-row-surface--dragging' : ''}`}
        style={swipeX !== 0 ? { transform: `translateX(${swipeX}px)` } : undefined}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishSwipe}
        onPointerCancel={finishSwipe}
      >
        {onSelect ? (
          <button type="button" class="flight-row-main flight-row-main--card" onClick={() => onSelect(flight)}>
            {cardBody}
          </button>
        ) : (
          cardBody
        )}

        {onDelete && (
          <button
            type="button"
            class="sr-only flight-row-kbd-delete"
            aria-label={m.flights.deleteButton(flight.flightNumber)}
            onClick={() => onDelete(flight)}
          >
            <TrashIcon />
            <span>{m.flights.deleteShort}</span>
          </button>
        )}
      </div>
    </li>
  );
}
