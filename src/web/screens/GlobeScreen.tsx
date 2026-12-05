import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { filterFlightListByYear, listFlightYears } from '../../shared/flightRecords.ts';
import type { Flight, FlightList } from '../../shared/flights.ts';
import type { SheetSnap } from '../../shared/sheetSnap.ts';
import { needsLiveRefresh } from '../../shared/tracking.ts';
import { getJson } from '../api.ts';
import { CalendarIcon, RecenterIcon } from '../components/Icons.tsx';
import { SegmentedControl } from '../components/SegmentedControl.tsx';
import { FlightSheet } from '../globe/FlightSheet.tsx';
import type { GlobeController } from '../globe/map.ts';
import { hasWebGLSupport } from '../globe/support.ts';
import { TripsSheet } from '../globe/TripsSheet.tsx';
import { useLocale } from '../locale.ts';

/** Live positions change every few minutes server-side: a minute is plenty for the globe. */
const REFRESH_MS = 60_000;

type GlobeStatus = 'loading' | 'ready' | 'no-webgl' | 'error';

export function GlobeScreen() {
  const { m } = useLocale();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<GlobeController | null>(null);
  const filteredFlightsRef = useRef<FlightList | null>(null);
  const yearFilterRef = useRef<number | null>(null);
  const [webgl] = useState<boolean>(() => {
    const ok = hasWebGLSupport();
    if (!ok) console.warn('[flaps:globe] WebGL unavailable; rendering fallback');
    return ok;
  });
  const [status, setStatus] = useState<GlobeStatus>(() => (webgl ? 'loading' : 'no-webgl'));
  const [offline, setOffline] = useState<boolean>(() => navigator.onLine === false);
  const [contextLost, setContextLost] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [flights, setFlights] = useState<FlightList | null>(null);
  const [yearFilter, setYearFilter] = useState<number | null>(null);
  const [yearPickerOpen, setYearPickerOpen] = useState(false);
  const [selectedFlightId, setSelectedFlightId] = useState<string | null>(null);
  const [flightSnap, setFlightSnap] = useState<SheetSnap>('peek');
  const [tripsSnap, setTripsSnap] = useState<SheetSnap>('peek');

  yearFilterRef.current = yearFilter;

  const availableYears = useMemo(() => listFlightYears(flights), [flights]);
  const filteredFlights = useMemo(
    () => (flights ? filterFlightListByYear(flights, yearFilter) : null),
    [flights, yearFilter],
  );
  filteredFlightsRef.current = filteredFlights;

  const loadFlights = (signal: AbortSignal, refit: boolean) =>
    getJson<FlightList>('/api/flights', signal)
      .then((data) => {
        if (signal.aborted) return;
        setFlights(data);
        const visible = filterFlightListByYear(data, yearFilterRef.current);
        filteredFlightsRef.current = visible;
        controllerRef.current?.setFlights(visible, { refit });
      })
      .catch(() => {});

  // biome-ignore lint/correctness/useExhaustiveDependencies: loadFlights only touches refs and state setters
  useEffect(() => {
    const ac = new AbortController();
    void loadFlights(ac.signal, true);
    return () => ac.abort();
  }, [attempt]);

  // Background refresh while a flight is in the air or about to leave; the camera is left alone.
  // biome-ignore lint/correctness/useExhaustiveDependencies: loadFlights only touches refs and state setters
  useEffect(() => {
    if (!flights || !needsLiveRefresh(flights.upcoming, Date.now())) return;
    const ac = new AbortController();
    const id = window.setInterval(() => !document.hidden && void loadFlights(ac.signal, false), REFRESH_MS);
    return () => {
      window.clearInterval(id);
      ac.abort();
    };
  }, [flights]);

  useEffect(() => {
    const container = containerRef.current;
    if (!webgl || !container) return;
    let cancelled = false;
    setStatus('loading');
    setContextLost(false);

    void import('../globe/map.ts')
      .then(({ mountGlobe }) => {
        if (cancelled) return;
        const ctrl = mountGlobe(container, {
          onReady: () => !cancelled && setStatus('ready'),
          onBasemapUnavailable: (u) => !cancelled && setOffline(u),
          onContextLost: (lost) => !cancelled && setContextLost(lost),
          onNeedsRecreate: () => !cancelled && setAttempt((n) => n + 1),
          onSelectFlight: (flight) => {
            if (cancelled) return;
            if (flight) {
              setSelectedFlightId(flight.id);
              setFlightSnap('peek');
            } else {
              setSelectedFlightId(null);
            }
          },
        });
        controllerRef.current = ctrl;
        if (filteredFlightsRef.current) ctrl.setFlights(filteredFlightsRef.current);
      })
      .catch(() => !cancelled && setStatus('error'));

    return () => {
      cancelled = true;
      controllerRef.current?.destroy();
      controllerRef.current = null;
    };
  }, [webgl, attempt]);

  const allVisibleFlights: Flight[] = filteredFlights ? [...filteredFlights.upcoming, ...filteredFlights.past] : [];
  const sheetFlight = selectedFlightId ? (allVisibleFlights.find((f) => f.id === selectedFlightId) ?? null) : null;

  const closeFlightSheet = () => {
    controllerRef.current?.selectFlight(null);
    setSelectedFlightId(null);
  };

  const pickFlight = (flight: Flight) => {
    // The map highlights and flies to the flight; a cancelled flight has no arc but still gets its sheet.
    setYearPickerOpen(false);
    setTripsSnap('peek');
    controllerRef.current?.selectFlight(flight.id);
    controllerRef.current?.flyToFlight(flight.id);
    setSelectedFlightId(flight.id);
    setFlightSnap('peek');
  };

  const handleYearChange = (val: string) => {
    const nextYear = val === 'all' ? null : Number(val);
    setYearFilter(nextYear);
    setYearPickerOpen(false);
    if (flights) {
      const nextList = filterFlightListByYear(flights, nextYear);
      filteredFlightsRef.current = nextList;
      controllerRef.current?.setFlights(nextList, { refit: true });
      if (selectedFlightId && ![...nextList.upcoming, ...nextList.past].some((f) => f.id === selectedFlightId)) {
        controllerRef.current?.selectFlight(null);
        setSelectedFlightId(null);
      }
    }
  };

  const handleRecenter = () => {
    controllerRef.current?.selectFlight(null);
    setSelectedFlightId(null);
    controllerRef.current?.recenter();
  };

  const arcCount = allVisibleFlights.filter((f) => f.status !== 'cancelled').length;
  const activeCount = filteredFlights ? filteredFlights.upcoming.filter((f) => f.status === 'active').length : 0;
  const activeSheetKind = sheetFlight ? 'flight' : 'trips';
  const activeSheetSnap = sheetFlight ? flightSnap : tripsSnap;

  const yearOptions = useMemo(
    () => [
      { value: 'all', label: m.globe.yearFilterAll },
      ...availableYears.map((y) => ({ value: String(y), label: String(y) })),
    ],
    [availableYears, m.globe.yearFilterAll],
  );

  return (
    <section
      class="globe-stage"
      aria-label={m.globe.mapLabel}
      data-webgl={webgl ? '1' : '0'}
      data-globe-status={status}
      data-globe-arcs={arcCount}
      data-sheet={activeSheetSnap}
      data-sheet-kind={activeSheetKind}
      data-focus-fallback=""
      tabIndex={-1}
    >
      {webgl && <div ref={containerRef} class="globe-canvas" />}
      <p class="sr-only" aria-live="polite">
        {m.globe.srSummary(arcCount, activeCount)}
      </p>
      <header class="globe-header">
        <div class="globe-header-bar">
          <h1 class="globe-title">{m.globe.title}</h1>
          <div class="globe-controls">
            {availableYears.length > 0 && (
              <button
                type="button"
                class={yearFilter !== null ? 'globe-fab globe-fab--active' : 'globe-fab'}
                aria-label={yearFilter !== null ? m.globe.yearFilterActive(yearFilter) : m.globe.yearFilterButton}
                aria-expanded={yearPickerOpen}
                aria-controls="globe-year-popover"
                onClick={() => setYearPickerOpen((prev) => !prev)}
                title={yearFilter !== null ? m.globe.yearFilterActive(yearFilter) : m.globe.yearFilterButton}
              >
                {yearFilter !== null ? (
                  <span class="globe-fab-year mono" translate={false}>
                    {String(yearFilter).slice(-2)}
                  </span>
                ) : (
                  <CalendarIcon />
                )}
              </button>
            )}
            {webgl && (
              <button
                type="button"
                class="globe-fab"
                aria-label={m.globe.recenter}
                title={m.globe.recenter}
                disabled={status !== 'ready'}
                onClick={handleRecenter}
              >
                <RecenterIcon />
              </button>
            )}
          </div>
        </div>
        {yearPickerOpen && availableYears.length > 0 && (
          <div id="globe-year-popover" class="globe-year-popover">
            <SegmentedControl
              legend={m.globe.yearFilterLabel}
              options={yearOptions}
              value={yearFilter === null ? 'all' : String(yearFilter)}
              onChange={handleYearChange}
              compact
            />
          </div>
        )}
      </header>
      {webgl && offline && (
        <div class="globe-banner" role="status" aria-live="polite">
          <span class="status-dot globe-banner-dot" aria-hidden="true" />
          <span>{m.globe.offlineBanner}</span>
        </div>
      )}
      {status === 'loading' && (
        <div class="globe-status-pill" role="status" aria-live="polite">
          {m.globe.loading}
        </div>
      )}
      {contextLost && (
        <div class="globe-overlay" role="status" aria-live="polite">
          <div class="sheet globe-card">
            <p class="sheet-title">{m.globe.contextLost}</p>
          </div>
        </div>
      )}
      {status === 'no-webgl' && (
        <div class="globe-overlay">
          <section class="sheet globe-card" aria-label={m.globe.noWebglTitle}>
            <h2 class="sheet-title">{m.globe.noWebglTitle}</h2>
            <p class="body-muted">{m.globe.noWebglBody}</p>
            <a class="btn btn--primary" href="#/flights">
              {m.globe.openFlightsCta}
            </a>
          </section>
        </div>
      )}
      {status === 'error' && (
        <div class="globe-overlay">
          <div class="sheet globe-card" role="alert">
            <h2 class="sheet-title">{m.globe.loadErrorTitle}</h2>
            <p class="body-muted">{m.globe.loadErrorBody}</p>
            <button type="button" class="btn btn--primary" onClick={() => setAttempt((n) => n + 1)}>
              {m.globe.retry}
            </button>
          </div>
        </div>
      )}
      {sheetFlight ? (
        <FlightSheet flight={sheetFlight} snap={flightSnap} onSnapChange={setFlightSnap} onClose={closeFlightSheet} />
      ) : (
        <TripsSheet
          flights={filteredFlights}
          snap={tripsSnap}
          onSnapChange={setTripsSnap}
          onSelect={pickFlight}
          activeYear={yearFilter}
        />
      )}
      {webgl && (
        <aside class="globe-credit" aria-label={m.globe.creditAriaLabel}>
          <span>{m.globe.creditPrefix}</span>{' '}
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">
            {m.globe.creditLinkLabel}
          </a>
        </aside>
      )}
    </section>
  );
}
