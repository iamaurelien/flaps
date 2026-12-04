import { useCallback, useEffect, useMemo, useState } from 'preact/hooks';
import type { FlightList } from '../../shared/flights.ts';
import { formatRegionName } from '../../shared/i18n/index.ts';
import { computePassportStats } from '../../shared/passport.ts';
import { buildYearMap, graticuleLines, MAP_HEIGHT, MAP_WIDTH, type MapPoint } from '../../shared/passportMap.ts';
import { getJson } from '../api.ts';
import { CalendarIcon, ShareIcon } from '../components/Icons.tsx';
import { SplitFlap } from '../components/SplitFlap.tsx';
import { formatDistanceKm, formatDurationMs } from '../format.ts';
import { getActiveMessages, useLocale } from '../locale.ts';
import { renderYearMapPng } from '../passport/yearMapImage.ts';

/** Étiquettes IATA seulement si la carte reste lisible. */
const MAX_LABELS = 30;
const pointsAttr = (segment: MapPoint[]): string => segment.map((p) => `${p.x},${p.y}`).join(' ');

export function PassportScreen() {
  const { locale, m } = useLocale();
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
      setError(getActiveMessages().passport.errorLoad);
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
      const distLabel = formatDistanceKm(yearMap.totalKm, locale);
      const blob = await renderYearMapPng(yearMap, {
        title: m.passport.shareTitle(year),
        subtitle: distLabel,
      });
      const file = new File([blob], m.passport.shareFileName(year), { type: 'image/png' });
      const nav = navigator as Navigator & { canShare?: (data: ShareData) => boolean };
      if (typeof navigator.share === 'function' && nav.canShare?.({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: m.passport.shareTitle(year),
          text: m.passport.shareText(year, distLabel),
        });
      } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = file.name;
        a.click();
        // révoqué plus tard : Safari peut annuler le téléchargement si l'URL est révoquée tout de suite
        window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
        setShareNote(m.passport.shareUnsupported);
      }
    } catch (err) {
      // l'utilisateur a fermé la feuille de partage : pas une erreur
      if (err instanceof Error && err.name === 'AbortError') return;
      setError(m.passport.shareError);
    } finally {
      setSharing(false);
    }
  }

  const statCells = [
    [formatDistanceKm(stats.totalKm, locale), m.passport.statDistance],
    [formatDurationMs(stats.flightMs, locale), m.passport.statHours],
    [String(stats.countries.length), m.passport.statCountries],
    [String(stats.airlines.length), m.passport.statAirlines],
  ] as const;

  return (
    <div class="stack">
      <header class="screen-header">
        <h1 class="screen-title">{m.passport.title}</h1>
        <a
          href="/api/passport.ics"
          download={m.passport.exportIcsFileName}
          class="btn btn--secondary btn--compact"
          aria-label={m.passport.exportIcsLabel(flights.length)}
        >
          <CalendarIcon />
          <span>{m.passport.exportIcs}</span>
        </a>
      </header>

      <div class="board-strip">
        <SplitFlap value={m.passport.flapCode} length={m.passport.flapCode.length} size="md" label={m.passport.title} />
        <SplitFlap
          value={String(Math.min(stats.flightCount, 99)).padStart(2, '0')}
          length={2}
          size="md"
          align="right"
          label={m.passport.flapCountLabel(stats.flightCount)}
        />
      </div>

      {error && (
        <div class="notice-error notice-error--action" role="alert">
          <span>{error}</span>
          <button type="button" class="btn btn--secondary btn--compact" onClick={() => void load()}>
            {m.passport.retry}
          </button>
        </div>
      )}

      {loading && !data ? (
        <div class="sheet" aria-busy="true" role="status" aria-live="polite">
          <span class="sr-only">{m.app.loading}</span>
        </div>
      ) : flights.length === 0 ? (
        <section class="sheet empty-state">
          <h2 class="sheet-title">{m.passport.emptyTitle}</h2>
          <p class="body-muted">{m.passport.emptyBody}</p>
        </section>
      ) : (
        <>
          <dl class="passport-stats">
            {statCells.map(([value, label]) => (
              <div class="stat-cell" key={label}>
                <dt class="stat-label">{label}</dt>
                <dd class="stat-value mono" translate={false}>
                  {value}
                </dd>
              </div>
            ))}
          </dl>

          {stats.activeCount > 0 && <p class="body-muted">{m.passport.activeNote(stats.activeCount)}</p>}
          {stats.cancelledCount > 0 && <p class="body-muted">{m.passport.cancelledNote(stats.cancelledCount)}</p>}
          {stats.unlocalizedCount > 0 && <p class="body-muted">{m.passport.unlocalizedNote(stats.unlocalizedCount)}</p>}

          <section class="sheet" aria-labelledby="passport-year-heading">
            <div class="year-nav">
              <button
                type="button"
                class="btn btn--secondary year-nav-btn"
                onClick={() => setYearIndex(Math.max(0, clampedIndex - 1))}
                disabled={clampedIndex <= 0}
                aria-label={m.passport.yearPrev}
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
                aria-label={m.passport.yearNext}
              >
                →
              </button>
            </div>
            {yearMap.flightCount === 0 ? (
              <p class="body-muted">{m.passport.mapEmpty}</p>
            ) : (
              <svg
                class="passport-map"
                viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`}
                role="img"
                aria-label={m.passport.mapLabel(year)}
              >
                <title>{m.passport.mapLabel(year)}</title>
                <desc>
                  {m.passport.mapSummary(
                    year,
                    yearMap.flightCount,
                    yearMap.airports.length,
                    formatDistanceKm(yearMap.totalKm, locale),
                  )}
                </desc>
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
              <span>{sharing ? m.passport.shareBusy : m.passport.shareMap}</span>
            </button>
            {shareNote && (
              <p class="body-muted" role="status" aria-live="polite">
                {shareNote}
              </p>
            )}
          </section>

          <section class="sheet">
            <h2 class="section-heading">{m.passport.countriesHeading}</h2>
            <ul class="chip-list">
              {stats.countries.map((country) => {
                const name = formatRegionName(country, locale);
                return (
                  <li
                    key={country}
                    class="code-chip mono"
                    translate={false}
                    title={name}
                    aria-label={name === country ? country : `${country} — ${name}`}
                  >
                    {country}
                  </li>
                );
              })}
            </ul>
            <h2 class="section-heading">{m.passport.airlinesHeading}</h2>
            <ul class="chip-list">
              {stats.airlines.map((airline) => (
                <li key={airline.iata} class="chip-airline">
                  <span class="mono chip-airline-code" translate={false}>
                    {airline.iata}
                  </span>
                  {airline.name && <span class="body-muted">{airline.name}</span>}
                  <span class="body-muted">{m.passport.airlineFlights(airline.flights)}</span>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
