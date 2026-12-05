import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { type Flight, type FlightList, totalFlights } from '../../shared/flights.ts';
import { deleteRequest, getJson } from '../api.ts';
import { FlightRow } from '../components/FlightRow.tsx';
import { FlightPlaneIcon, PlusIcon } from '../components/Icons.tsx';
import { SplitFlap } from '../components/SplitFlap.tsx';
import {
  flightStatusDisplay,
  formatDayOffsetBadge,
  formatDistanceKm,
  formatDurationMs,
  formatFlightTime,
  formatLocalDateHeading,
} from '../format.ts';
import { getActiveMessages, useLocale } from '../locale.ts';
import { routeHref } from '../router.ts';

export interface AddedFlightNotice {
  id: string;
  flightNumber: string;
}

export interface FlightsScreenProps {
  addedNotice: AddedFlightNotice | null;
  focusedFlightId?: string | null;
  onClearNotice: () => void;
}

interface PendingDelete {
  flight: Flight;
  timerId: number;
}

const UNDO_TIMEOUT_MS = 5_000;
const CLOCK_TICK_MS = 30_000;

function groupByDate(flights: readonly Flight[]): Array<{ date: string; items: Flight[] }> {
  const groups: Array<{ date: string; items: Flight[] }> = [];
  for (const flight of flights) {
    const last = groups[groups.length - 1];
    if (last && last.date === flight.flightDate) {
      last.items.push(flight);
    } else {
      groups.push({ date: flight.flightDate, items: [flight] });
    }
  }
  return groups;
}

function NextFlightHero({ flight }: { flight: Flight }) {
  const { locale, m } = useLocale();
  const status = flightStatusDisplay(flight, locale);
  const depTime = formatFlightTime(flight.scheduledDeparture, flight.origin.tz);
  const arrTime = formatFlightTime(flight.scheduledArrival, flight.destination.tz);
  const offsetText = formatDayOffsetBadge(flight.arrivalDayOffset);
  const offsetLabel = m.flights.dayOffsetLabel(flight.arrivalDayOffset);
  const isCancelled = flight.status === 'cancelled';
  const durationMs = Date.parse(flight.scheduledArrival) - Date.parse(flight.scheduledDeparture);
  const gateMeta = [
    flight.departureTerminal ? m.flights.terminalShort(flight.departureTerminal) : null,
    flight.departureGate ? m.flights.gateShort(flight.departureGate) : null,
  ]
    .filter((v): v is string => Boolean(v))
    .join(' · ');

  return (
    <section class="sheet flight-hero" aria-labelledby="next-flight-heading">
      <div class="flight-hero-head">
        <div>
          <h2 id="next-flight-heading" class="section-heading section-heading--flush">
            {m.flights.nextFlightHeading}
          </h2>
          <p class="flight-hero-sub">
            <span class="mono" translate={false}>
              {flight.flightNumber}
            </span>
            {flight.airline.name ? ` · ${flight.airline.name}` : ''}
          </p>
        </div>
        <span class={`status-pill status-pill--${status.tone}`}>
          <span class="status-dot" aria-hidden="true" />
          <span>{status.label}</span>
        </span>
      </div>

      <div class="flight-hero-board">
        <div class="flight-hero-leg">
          <SplitFlap value={flight.origin.iata} length={3} size="md" label={flight.origin.iata} />
          <span class={`flight-hero-time mono${isCancelled ? ' flight-times--cancelled' : ''}`} translate={false}>
            {depTime}
          </span>
          <span class="flight-hero-city">{flight.origin.city}</span>
        </div>

        <div class="flight-hero-mid mono" aria-hidden="true" translate={false}>
          <span class="flight-hero-arrow">
            <FlightPlaneIcon />
          </span>
          <span class="flight-hero-dur">{formatDurationMs(durationMs, locale)}</span>
        </div>

        <div class="flight-hero-leg flight-hero-leg--end">
          <SplitFlap value={flight.destination.iata} length={3} size="md" label={flight.destination.iata} />
          <span class={`flight-hero-time mono${isCancelled ? ' flight-times--cancelled' : ''}`} translate={false}>
            {arrTime}
            {offsetText && (
              <sup class="day-offset">
                <span aria-hidden="true">{offsetText}</span>
                <span class="sr-only"> ({offsetLabel})</span>
              </sup>
            )}
          </span>
          <span class="flight-hero-city">{flight.destination.city}</span>
        </div>
      </div>

      <p class="flight-hero-foot body-muted">
        <span>
          {formatLocalDateHeading(flight.flightDate, locale)}
          {gateMeta ? ` · ${gateMeta}` : ''}
        </span>
        <span class="mono" translate={false}>
          {formatDistanceKm(flight.distanceKm, locale)}
        </span>
      </p>
    </section>
  );
}

export function FlightsScreen({ addedNotice, focusedFlightId = null, onClearNotice }: FlightsScreenProps) {
  const { locale, m } = useLocale();
  const [data, setData] = useState<FlightList | null>(null);
  const [tab, setTab] = useState<'upcoming' | 'past'>('upcoming');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const pendingRef = useRef<PendingDelete | null>(null);
  const mountedRef = useRef(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await getJson<FlightList>('/api/flights');
      if (mountedRef.current) setData(list);
    } catch {
      if (mountedRef.current) setError(getActiveMessages().flights.errorLoad);
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void load();
    return () => {
      mountedRef.current = false;
    };
  }, [load]);

  const commitDelete = useCallback(
    async (flight: Flight) => {
      try {
        await deleteRequest(`/api/flights/${flight.id}`);
        if (mountedRef.current) {
          setData((prev) =>
            prev
              ? {
                  upcoming: prev.upcoming.filter((f) => f.id !== flight.id),
                  past: prev.past.filter((f) => f.id !== flight.id),
                }
              : prev,
          );
        }
      } catch {
        if (mountedRef.current) {
          setError(getActiveMessages().flights.errorDelete);
          void load();
        }
      }
    },
    [load],
  );

  // Flush any pending deletion when leaving the screen so deletes are never silently dropped.
  useEffect(() => {
    return () => {
      const active = pendingRef.current;
      if (active) {
        window.clearTimeout(active.timerId);
        pendingRef.current = null;
        void deleteRequest(`/api/flights/${active.flight.id}`).catch(() => {});
      }
    };
  }, []);

  // Tick the clock every 30 s while there is an upcoming/active flight so active progress bars stay fresh.
  const hasUpcoming = (data?.upcoming.length ?? 0) > 0;
  useEffect(() => {
    if (!hasUpcoming) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), CLOCK_TICK_MS);
    return () => window.clearInterval(id);
  }, [hasUpcoming]);

  useEffect(() => {
    const targetId = addedNotice?.id ?? focusedFlightId;
    if (!targetId || !data) return;
    const inPast = data.past.some((f) => f.id === targetId);
    if (inPast) setTab('past');
    else if (data.upcoming.some((f) => f.id === targetId)) setTab('upcoming');
    const raf = window.requestAnimationFrame(() => {
      const el = document.getElementById(`flight-${targetId}`);
      if (!el) return;
      el.scrollIntoView?.({ block: 'center' });
      el.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [addedNotice, focusedFlightId, data]);

  const handleRequestDelete = useCallback(
    (flight: Flight) => {
      setError(null);
      onClearNotice();
      const prev = pendingRef.current;
      if (prev) {
        window.clearTimeout(prev.timerId);
        pendingRef.current = null;
        void commitDelete(prev.flight);
      }
      const timerId = window.setTimeout(() => {
        if (pendingRef.current?.flight.id !== flight.id) return;
        pendingRef.current = null;
        setPendingDelete(null);
        void commitDelete(flight);
      }, UNDO_TIMEOUT_MS);
      const next: PendingDelete = { flight, timerId };
      pendingRef.current = next;
      setPendingDelete(next);
    },
    [commitDelete, onClearNotice],
  );

  const handleUndoDelete = useCallback(() => {
    const active = pendingRef.current;
    if (!active) return;
    window.clearTimeout(active.timerId);
    pendingRef.current = null;
    setPendingDelete(null);
  }, []);

  const effectiveData = useMemo<FlightList | null>(() => {
    if (!data) return null;
    if (!pendingDelete) return data;
    const hiddenId = pendingDelete.flight.id;
    return {
      upcoming: data.upcoming.filter((f) => f.id !== hiddenId),
      past: data.past.filter((f) => f.id !== hiddenId),
    };
  }, [data, pendingDelete]);

  const upcomingCount = effectiveData?.upcoming.length ?? 0;
  const pastCount = effectiveData?.past.length ?? 0;
  const totalCount = effectiveData ? totalFlights(effectiveData) : 0;
  const flapDigits = Math.min(Math.max(String(totalCount).length, 2), 4);
  const nextFlight = effectiveData?.upcoming[0] ?? null;
  const visibleFlights = effectiveData ? (tab === 'upcoming' ? effectiveData.upcoming : effectiveData.past) : [];
  const grouped = groupByDate(visibleFlights);

  return (
    <div class="stack">
      <header class="screen-header">
        <h1 class="screen-title">{m.flights.title}</h1>
        <a href={routeHref('flights-new')} class="btn btn--primary btn--compact">
          <PlusIcon />
          <span>{m.flights.addAction}</span>
        </a>
      </header>

      <div class="board-strip">
        <SplitFlap value={m.flights.flapTitle} length={m.flights.flapTitle.length} size="md" label={m.flights.title} />
        <SplitFlap
          value={String(Math.min(totalCount, 9999)).padStart(flapDigits, '0')}
          length={flapDigits}
          size="md"
          align="right"
          label={m.flights.flapCountLabel(totalCount)}
        />
      </div>

      {addedNotice && (
        <output class="notice-success" aria-live="polite">
          {m.flights.addedBanner(addedNotice.flightNumber)}
        </output>
      )}

      {error && (
        <div class="notice-error notice-error--action" role="alert">
          <span>{error}</span>
          <button type="button" class="btn btn--secondary btn--compact" onClick={() => void load()}>
            {m.flights.retry}
          </button>
        </div>
      )}

      {loading && !effectiveData ? (
        <div class="sheet" aria-busy="true" role="status" aria-live="polite">
          <div class="skeleton-block skeleton-block--short" />
          <div class="skeleton-block skeleton-block--wide" />
          <div class="skeleton-block skeleton-block--wide" />
          <span class="sr-only">{m.app.loading}</span>
        </div>
      ) : effectiveData ? (
        <>
          {tab === 'upcoming' && nextFlight && <NextFlightHero flight={nextFlight} />}

          <fieldset class="segmented segmented--2">
            <legend class="sr-only">{m.flights.tabsLabel}</legend>
            <button
              type="button"
              class="segmented-option"
              aria-pressed={tab === 'upcoming'}
              onClick={() => setTab('upcoming')}
            >
              {m.flights.tabUpcoming(upcomingCount)}
            </button>
            <button type="button" class="segmented-option" aria-pressed={tab === 'past'} onClick={() => setTab('past')}>
              {m.flights.tabPast(pastCount)}
            </button>
          </fieldset>

          {visibleFlights.length === 0 ? (
            <section class="sheet empty-state">
              <h2 class="sheet-title">
                {tab === 'upcoming' ? m.flights.emptyUpcomingTitle : m.flights.emptyPastTitle}
              </h2>
              <p class="body-muted">{tab === 'upcoming' ? m.flights.emptyUpcomingBody : m.flights.emptyPastBody}</p>
              {tab === 'upcoming' && (
                <a href={routeHref('flights-new')} class="btn btn--primary">
                  <PlusIcon />
                  <span>{m.flights.addFlightCta}</span>
                </a>
              )}
            </section>
          ) : (
            <div class="stack">
              {grouped.map((group) => (
                <section key={group.date} class="stack--tight">
                  <h2 class="section-heading">{formatLocalDateHeading(group.date, locale)}</h2>
                  <div class="sheet sheet--flush">
                    <ul class="flight-list">
                      {group.items.map((flight) => (
                        <FlightRow key={flight.id} flight={flight} nowMs={nowMs} onDelete={handleRequestDelete} />
                      ))}
                    </ul>
                  </div>
                </section>
              ))}
            </div>
          )}
        </>
      ) : null}

      {pendingDelete && (
        <div class="undo-toast" role="status" aria-live="polite">
          <span class="undo-toast-text">{m.flights.deletedBanner(pendingDelete.flight.flightNumber)}</span>
          <button type="button" class="btn-inline undo-toast-btn" onClick={handleUndoDelete}>
            {m.flights.undoDelete}
          </button>
        </div>
      )}
    </div>
  );
}
