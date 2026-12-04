import { useEffect, useRef, useState } from 'preact/hooks';
import type { Flight, FlightList } from '../../shared/flights.ts';
import type { SheetSnap } from '../../shared/sheetSnap.ts';
import { needsLiveRefresh } from '../../shared/tracking.ts';
import { getJson } from '../api.ts';
import { SplitFlap } from '../components/SplitFlap.tsx';
import { FlightSheet } from '../globe/FlightSheet.tsx';
import type { GlobeController } from '../globe/map.ts';
import { hasWebGLSupport } from '../globe/support.ts';
import { TripsSheet } from '../globe/TripsSheet.tsx';
import { useLocale } from '../locale.ts';

/** Live positions change every few minutes server-side: a minute is plenty for the globe. */
const REFRESH_MS = 60_000;

type GlobeStatus = 'loading' | 'ready' | 'no-webgl' | 'error';
type SheetView = { kind: 'flight'; id: string } | { kind: 'trips' } | null;

export function GlobeScreen() {
  const { m } = useLocale();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<GlobeController | null>(null);
  const flightsRef = useRef<FlightList | null>(null);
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
  const [sheet, setSheet] = useState<SheetView>(null);
  const [snap, setSnap] = useState<SheetSnap>('peek');

  const loadFlights = (signal: AbortSignal, refit: boolean) =>
    getJson<FlightList>('/api/flights', signal)
      .then((data) => {
        if (signal.aborted) return;
        flightsRef.current = data;
        setFlights(data);
        controllerRef.current?.setFlights(data, { refit });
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
              setSheet({ kind: 'flight', id: flight.id });
              setSnap('peek');
            } else {
              setSheet((prev) => (prev?.kind === 'flight' ? null : prev));
            }
          },
        });
        controllerRef.current = ctrl;
        if (flightsRef.current) ctrl.setFlights(flightsRef.current);
      })
      .catch(() => !cancelled && setStatus('error'));

    return () => {
      cancelled = true;
      controllerRef.current?.destroy();
      controllerRef.current = null;
    };
  }, [webgl, attempt]);

  const allFlights: Flight[] = flights ? [...flights.upcoming, ...flights.past] : [];
  const sheetFlight = sheet?.kind === 'flight' ? (allFlights.find((f) => f.id === sheet.id) ?? null) : null;

  const closeSheet = () => {
    controllerRef.current?.selectFlight(null);
    setSheet(null);
  };
  const openTrips = () => {
    controllerRef.current?.selectFlight(null);
    setSheet({ kind: 'trips' });
    setSnap('open');
  };
  const pickFlight = (flight: Flight) => {
    // The map highlights and flies to the flight; a cancelled flight has no arc but still gets its sheet.
    controllerRef.current?.selectFlight(flight.id);
    controllerRef.current?.flyToFlight(flight.id);
    setSheet({ kind: 'flight', id: flight.id });
    setSnap('peek');
  };

  const arcCount = flights ? [...flights.upcoming, ...flights.past].filter((f) => f.status !== 'cancelled').length : 0;
  const activeCount = flights ? flights.upcoming.filter((f) => f.status === 'active').length : 0;

  return (
    <section
      class="globe-stage"
      aria-label={m.globe.mapLabel}
      data-webgl={webgl ? '1' : '0'}
      data-globe-status={status}
      data-globe-arcs={arcCount}
      data-sheet={sheet ? snap : 'none'}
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
          <div class="globe-header-actions">
            <button
              type="button"
              class="btn btn--secondary globe-trips-btn"
              aria-haspopup="dialog"
              aria-expanded={sheet?.kind === 'trips'}
              onClick={openTrips}
            >
              {m.globe.tripsButton}
            </button>
            <SplitFlap value={m.globe.flapCode} length={m.globe.flapCode.length} size="sm" label={m.globe.title} />
          </div>
        </div>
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
      {sheet?.kind === 'flight' && sheetFlight && (
        <FlightSheet flight={sheetFlight} snap={snap} onSnapChange={setSnap} onClose={closeSheet} />
      )}
      {sheet?.kind === 'trips' && (
        <TripsSheet flights={flights} snap={snap} onSnapChange={setSnap} onClose={closeSheet} onSelect={pickFlight} />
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
