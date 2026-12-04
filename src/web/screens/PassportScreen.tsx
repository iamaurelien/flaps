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

/** Étiquettes IATA seulement si la carte reste lisible. */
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
      } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = file.name;
        a.click();
        // révoqué plus tard : Safari peut annuler le téléchargement si l'URL est révoquée tout de suite
        window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
        setShareNote(fr.passport.shareUnsupported);
      }
    } catch (err) {
      // l'utilisateur a fermé la feuille de partage : pas une erreur
      if (err instanceof Error && err.name === 'AbortError') return;
      setError(fr.passport.shareError);
    } finally {
      setSharing(false);
    }
  }

  const statCells = [
    [formatDistanceKm(stats.totalKm), fr.passport.statDistance],
    [formatDurationMs(stats.flightMs), fr.passport.statHours],
    [String(stats.countries.length), fr.passport.statCountries],
    [String(stats.airlines.length), fr.passport.statAirlines],
  ] as const;

  return (
    <div class="stack">
      <header class="screen-header">
        <h1 class="screen-title">{fr.passport.title}</h1>
        <a
          href="/api/passport.ics"
          download="flaps-vols.ics"
          class="btn btn--secondary btn--compact"
          aria-label={fr.passport.exportIcsLabel(flights.length)}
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
          <span class="sr-only">{fr.app.loading}</span>
        </div>
      ) : flights.length === 0 ? (
        <section class="sheet empty-state">
          <h2 class="sheet-title">{fr.passport.emptyTitle}</h2>
          <p class="body-muted">{fr.passport.emptyBody}</p>
        </section>
      ) : (
        <>
          <dl class="passport-stats">
            {statCells.map(([value, label]) => (
              <div class="stat-cell" key={label}>
                <dd class="stat-value mono" translate={false}>
                  {value}
                </dd>
                <dt class="stat-label">{label}</dt>
              </div>
            ))}
          </dl>

          {stats.activeCount > 0 && <p class="body-muted">{fr.passport.activeNote(stats.activeCount)}</p>}
          {stats.cancelledCount > 0 && <p class="body-muted">{fr.passport.cancelledNote(stats.cancelledCount)}</p>}
          {stats.unlocalizedCount > 0 && (
            <p class="body-muted">{fr.passport.unlocalizedNote(stats.unlocalizedCount)}</p>
          )}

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
              <h2 id="passport-year-heading" class="year-nav-year mono">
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
                    <circle class="passport-map-dot" cx={airport.x} cy={airport.y} r={1.7} />
                    {yearMap.airports.length <= MAX_LABELS && (
                      <text
                        class="passport-map-label"
                        x={Math.min(airport.x + 2.6, MAP_WIDTH - 11)}
                        y={airport.y + 1.2}
                      >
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
            <h2 class="section-heading">{fr.passport.airlinesHeading}</h2>
            <ul class="chip-list">
              {stats.airlines.map((airline) => (
                <li key={airline.iata} class="chip-airline">
                  <span class="mono chip-airline-code" translate={false}>
                    {airline.iata}
                  </span>
                  {airline.name && <span class="body-muted">{airline.name}</span>}
                  <span class="body-muted">{fr.passport.airlineFlights(airline.flights)}</span>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
