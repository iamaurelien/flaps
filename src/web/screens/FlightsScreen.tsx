import { useCallback, useEffect, useState } from 'preact/hooks';
import type { Flight, FlightList } from '../../shared/flights.ts';
import { fr } from '../../shared/i18n/fr.ts';
import { deleteRequest, getJson } from '../api.ts';
import { FlightRow } from '../components/FlightRow.tsx';
import { PlusIcon } from '../components/Icons.tsx';
import { SplitFlap } from '../components/SplitFlap.tsx';
import {
  flightStatusDisplay,
  formatDayOffsetBadge,
  formatDistanceKm,
  formatDurationMs,
  formatFlightTime,
  formatLocalDateHeading,
} from '../format.ts';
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
  const status = flightStatusDisplay(flight);
  const depTime = formatFlightTime(flight.scheduledDeparture, flight.origin.tz);
  const arrTime = formatFlightTime(flight.scheduledArrival, flight.destination.tz);
  const offsetText = formatDayOffsetBadge(flight.arrivalDayOffset);
  const offsetLabel = fr.flights.dayOffsetLabel(flight.arrivalDayOffset);
  const isCancelled = flight.status === 'cancelled';
  const durationMs = Date.parse(flight.scheduledArrival) - Date.parse(flight.scheduledDeparture);

  return (
    <section class="sheet flight-hero" aria-labelledby="next-flight-heading">
      <div class="flight-hero-head">
        <div>
          <h2 id="next-flight-heading" class="section-heading section-heading--flush">
            {fr.flights.nextFlightHeading}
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
          <span class="flight-hero-arrow">→</span>
          <span class="flight-hero-dur">{formatDurationMs(durationMs)}</span>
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
        <span>{formatLocalDateHeading(flight.flightDate)}</span>
        <span class="mono" translate={false}>
          {formatDistanceKm(flight.distanceKm)}
        </span>
      </p>
    </section>
  );
}

export function FlightsScreen({ addedNotice, focusedFlightId = null, onClearNotice }: FlightsScreenProps) {
  const [data, setData] = useState<FlightList | null>(null);
  const [tab, setTab] = useState<'upcoming' | 'past'>('upcoming');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await getJson<FlightList>('/api/flights');
      setData(list);
    } catch {
      setError(fr.flights.errorLoad);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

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

  async function handleDelete(id: string): Promise<void> {
    setDeletingId(id);
    setError(null);
    onClearNotice();
    try {
      await deleteRequest(`/api/flights/${id}`);
      await load();
    } catch {
      setError(fr.flights.errorDelete);
    } finally {
      setDeletingId(null);
    }
  }

  const upcomingCount = data?.upcoming.length ?? 0;
  const pastCount = data?.past.length ?? 0;
  const nextFlight = data?.upcoming[0] ?? null;
  const visibleFlights = data ? (tab === 'upcoming' ? data.upcoming : data.past) : [];
  const grouped = groupByDate(visibleFlights);

  return (
    <div class="stack">
      <header class="screen-header">
        <h1 class="screen-title">{fr.flights.title}</h1>
        <a href={routeHref('flights-new')} class="btn btn--primary btn--compact">
          <PlusIcon />
          <span>{fr.flights.addAction}</span>
        </a>
      </header>

      <div class="board-strip">
        <SplitFlap value={fr.flights.flapTitle} length={4} size="md" label={fr.flights.title} />
        <SplitFlap
          value={String(Math.min(upcomingCount, 99)).padStart(2, '0')}
          length={2}
          size="md"
          align="right"
          label={fr.flights.flapCountLabel(upcomingCount)}
        />
      </div>

      {addedNotice && (
        <output class="notice-success" aria-live="polite">
          {fr.flights.addedBanner(addedNotice.flightNumber)}
        </output>
      )}

      {error && (
        <div class="notice-error notice-error--action" role="alert">
          <span>{error}</span>
          <button type="button" class="btn btn--secondary btn--compact" onClick={() => void load()}>
            {fr.flights.retry}
          </button>
        </div>
      )}

      {loading && !data ? (
        <div class="sheet" aria-busy="true" role="status" aria-live="polite">
          <div class="skeleton-block skeleton-block--short" />
          <div class="skeleton-block skeleton-block--wide" />
          <div class="skeleton-block skeleton-block--wide" />
          <span class="sr-only">{fr.app.loading}</span>
        </div>
      ) : data ? (
        <>
          {tab === 'upcoming' && nextFlight && <NextFlightHero flight={nextFlight} />}

          <fieldset class="segmented segmented--2">
            <legend class="sr-only">{fr.flights.tabsLabel}</legend>
            <button
              type="button"
              class="segmented-option"
              aria-pressed={tab === 'upcoming'}
              onClick={() => setTab('upcoming')}
            >
              {fr.flights.tabUpcoming(upcomingCount)}
            </button>
            <button type="button" class="segmented-option" aria-pressed={tab === 'past'} onClick={() => setTab('past')}>
              {fr.flights.tabPast(pastCount)}
            </button>
          </fieldset>

          {visibleFlights.length === 0 ? (
            <section class="sheet empty-state">
              <h2 class="sheet-title">
                {tab === 'upcoming' ? fr.flights.emptyUpcomingTitle : fr.flights.emptyPastTitle}
              </h2>
              <p class="body-muted">{tab === 'upcoming' ? fr.flights.emptyUpcomingBody : fr.flights.emptyPastBody}</p>
              {tab === 'upcoming' && (
                <a href={routeHref('flights-new')} class="btn btn--primary">
                  <PlusIcon />
                  <span>{fr.flights.addFlightCta}</span>
                </a>
              )}
            </section>
          ) : (
            <div class="stack">
              {grouped.map((group) => (
                <section key={group.date} class="stack--tight">
                  <h3 class="section-heading">{formatLocalDateHeading(group.date)}</h3>
                  <div class="sheet sheet--flush">
                    <ul class="flight-list">
                      {group.items.map((flight) => (
                        <FlightRow
                          key={flight.id}
                          flight={flight}
                          deleting={deletingId === flight.id}
                          onDelete={handleDelete}
                        />
                      ))}
                    </ul>
                  </div>
                </section>
              ))}
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}
