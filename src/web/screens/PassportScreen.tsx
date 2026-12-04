import { useCallback, useEffect, useMemo, useState } from 'preact/hooks';
import type { FlightList } from '../../shared/flights.ts';
import { fr } from '../../shared/i18n/fr.ts';
import { computePassportStats } from '../../shared/passport.ts';
import { buildYearMap, graticuleLines, MAP_HEIGHT, MAP_WIDTH, type MapPoint } from '../../shared/passportMap.ts';
import { getJson } from '../api.ts';
import { CalendarIcon, ShareIcon } from '../components/Icons.tsx';
import { SplitFlap } from '../components/SplitFlap.tsx';
import { formatDistanceKm, formatDurationMs } from '../format.ts';
import { renderYearMapPng } from '../passport/yearMapImage.ts';

/** Étiquettes IATA affichées seulement si la carte reste lisible (borné à 30 aéroports). */
const MAX_LABELS = 30;

const pointsAttr = (segment: MapPoint[]): string => segment.map((p) => `${p.x},${p.y}`).join(' ');

export function PassportScreen() {
  const [data, setData] = useState<FlightList | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [yearIndex, setYearIndex] = useState(0);
  const [sharing, setSharing] = useState(false);
  const [shareNote, setShareNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await getJson<FlightList>('/api/flights'));
    } catch {
      setError(fr.passport.errorLoad);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const flights = useMemo(() => (data ? [...data.upcoming, ...data.past] : []), [data]);
  const stats = useMemo(() => computePassportStats(flights), [flights]);
  const years = stats.years;
  const clampedIndex = Math.min(yearIndex, Math.max(years.length - 1, 0));
  const year = years[clampedIndex] ?? new Date().getUTCFullYear();
  const yearMap = useMemo(() => buildYearMap(flights, year), [flights, year]);
  const totalFlights = flights.length;

  async function handleShare(): Promise<void> {
    if (sharing || yearMap.flightCount === 0) return;
    setSharing(true);
    setShareNote(null);
    try {
      const blob = await renderYearMapPng(yearMap, {
        title: fr.passport.shareTitle(year),
        subtitle: formatDistanceKm(yearMap.totalKm),
      });
      const file = new File([blob], fr.passport.shareFileName(year), { type: 'image/png' });
      const nav = navigator as Navigator & { canShare?: (data: ShareData) => boolean };
      if (typeof navigator.share === 'function' && nav.canShare?.({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: fr.passport.shareTitle(year),
          text: fr.passport.shareText(year, formatDistanceKm(yearMap.totalKm)),
        });
        setShareNote(fr.passport.shareDone);
      } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = file.name;
        a.click();
        URL.revokeObjectURL(url);
        setShareNote(fr.passport.shareUnsupported);
      }
    } catch {
      setError(fr.passport.errorLoad);
    } finally {
      setSharing(false);
    }
  }

  return (
    <div class="stack">
      <header class="screen-header">
        <h1 class="screen-title">{fr.passport.title}</h1>
        <a
          href="/api/passport.ics"
          download="flaps-vols.ics"
          class="btn btn--secondary btn--compact"
          aria-label={fr.passport.exportIcsLabel(totalFlights)}
        >
          <CalendarIcon />
          <span>{fr.passport.exportIcs}</span>
        </a>
      </header>

      <div class="board-strip">
        <SplitFlap
          value={fr.passport.flapCode}
          length={fr.passport.flapCode.length}
          size="md"
          label={fr.passport.title}
        />
        <SplitFlap
          value={String(Math.min(stats.flightCount, 99)).padStart(2, '0')}
          length={2}
          size="md"
          align="right"
          label={fr.passport.flapCountLabel(stats.flightCount)}
        />
      </div>

      {error && (
        <div class="notice-error notice-error--action" role="alert">
          <span>{error}</span>
          <button type="button" class="btn btn--secondary btn--compact" onClick={() => void load()}>
            {fr.passport.retry}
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
      ) : totalFlights === 0 ? (
        <section class="sheet empty-state">
          <h2 class="sheet-title">{fr.passport.emptyTitle}</h2>
          <p class="body-muted">{fr.passport.emptyBody}</p>
        </section>
      ) : (
        <>
          <div class="passport-stats">
            <div class="stat-cell">
              <span class="stat-value mono" translate={false}>
                {formatDistanceKm(stats.totalKm)}
              </span>
              <span class="stat-label">{fr.passport.statDistance}</span>
            </div>
            <div class="stat-cell">
              <span class="stat-value mono" translate={false}>
                {formatDurationMs(stats.flightMs)}
              </span>
              <span class="stat-label">{fr.passport.statHours}</span>
            </div>
            <div class="stat-cell">
              <span class="stat-value mono">{stats.countries.length}</span>
              <span class="stat-label">{fr.passport.statCountries}</span>
            </div>
            <div class="stat-cell">
              <span class="stat-value mono">{stats.airlines.length}</span>
              <span class="stat-label">{fr.passport.statAirlines}</span>
            </div>
          </div>

          {stats.cancelledCount > 0 && <p class="body-muted">{fr.passport.cancelledNote(stats.cancelledCount)}</p>}

          <section class="sheet" aria-labelledby="passport-year-heading">
            <div class="year-nav">
              <button
                type="button"
                class="btn btn--secondary year-nav-btn"
                onClick={() => setYearIndex(Math.max(0, clampedIndex - 1))}
                disabled={clampedIndex <= 0}
                aria-label={fr.passport.yearPrev}
              >
                ←
              </button>
              <h2 id="passport-year-heading" class="year-nav-year mono" aria-live="polite">
                {year}
              </h2>
              <button
                type="button"
                class="btn btn--secondary year-nav-btn"
                onClick={() => setYearIndex(Math.min(years.length - 1, clampedIndex + 1))}
                disabled={clampedIndex >= years.length - 1}
                aria-label={fr.passport.yearNext}
              >
                →
              </button>
            </div>
            {yearMap.flightCount === 0 ? (
              <p class="body-muted">{fr.passport.mapEmpty}</p>
            ) : (
              <svg
                class="passport-map"
                viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`}
                role="img"
                aria-label={fr.passport.mapLabel(year)}
              >
                <g>
                  {graticuleLines().map((line, i) => (
                    <polyline key={`g${i}`} class="passport-map-grid" points={pointsAttr(line)} />
                  ))}
                  {yearMap.arcs.map((arc) =>
                    arc.segments.map((segment, i) => (
                      <polyline key={`${arc.id}-${i}`} class="passport-map-arc" points={pointsAttr(segment)} />
                    )),
                  )}
                </g>
                {yearMap.airports.map((airport) => (
                  <g key={airport.iata}>
                    <circle class="passport-map-dot" cx={airport.x} cy={airport.y} r={1.7}>
                      <title>{airport.iata}</title>
                    </circle>
                    {yearMap.airports.length <= MAX_LABELS && (
                      <text class="passport-map-label" x={airport.x + 2.6} y={airport.y + 1.2}>
                        {airport.iata}
                      </text>
                    )}
                  </g>
                ))}
              </svg>
            )}
            <button
              type="button"
              class="btn btn--primary"
              onClick={() => void handleShare()}
              disabled={sharing || yearMap.flightCount === 0}
            >
              <ShareIcon />
              <span>{sharing ? fr.passport.shareBusy : fr.passport.shareMap}</span>
            </button>
            {shareNote && (
              <p class="body-muted" role="status" aria-live="polite">
                {shareNote}
              </p>
            )}
          </section>

          <section class="sheet">
            <h2 class="section-heading">{fr.passport.countriesHeading}</h2>
            <ul class="chip-list">
              {stats.countries.map((country) => (
                <li key={country} class="code-chip mono" translate={false}>
                  {country}
                </li>
              ))}
            </ul>
          </section>

          <section class="sheet">
            <h2 class="section-heading">{fr.passport.airlinesHeading}</h2>
            <ul class="chip-list">
              {stats.airlines.map((airline) => (
                <li key={airline.iata} class="chip-airline">
                  <span class="mono chip-airline-code" translate={false}>
                    {airline.iata}
                  </span>
                  {airline.name && <span class="chip-airline-name">{airline.name}</span>}
                  <span class="chip-airline-count body-muted">{fr.passport.airlineFlights(airline.flights)}</span>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
