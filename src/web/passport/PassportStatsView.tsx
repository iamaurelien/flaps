import type { FlightRecords } from '../../shared/flightRecords.ts';
import { airlineBadgeTone } from '../../shared/flights.ts';
import { formatRegionName } from '../../shared/i18n/index.ts';
import { flagEmoji, type PassportDocument } from '../../shared/passportDocument.ts';
import { ChevronLeftIcon, ChevronRightIcon, ShareIcon } from '../components/Icons.tsx';
import { formatDistanceKm, formatDurationMs, formatEarthLaps, formatIssueDate } from '../format.ts';
import { useLocale } from '../locale.ts';

export interface PassportStatsViewProps {
  doc: PassportDocument;
  records: FlightRecords;
  year: number;
  prevYear: number | null;
  nextYear: number | null;
  onSelectYear: (year: number) => void;
  emojiOk: boolean;
  loading: boolean;
  sharing: boolean;
  onShare: () => void;
}

export function PassportStatsView({
  doc,
  records,
  year,
  prevYear,
  nextYear,
  onSelectYear,
  emojiOk,
  loading,
  sharing,
  onShare,
}: PassportStatsViewProps) {
  const { locale, m } = useLocale();
  const { stats, map } = doc;
  const shareLabel = sharing ? m.passport.shareBusy : m.passport.shareMap;

  if (loading) {
    return (
      <div class="sheet" aria-busy="true" role="status" aria-live="polite">
        <div class="skeleton-block skeleton-block--short" />
        <div class="skeleton-block skeleton-block--wide" />
        <div class="skeleton-block skeleton-block--wide" />
        <span class="sr-only">{m.app.loading}</span>
      </div>
    );
  }

  return (
    <section class="bento-view stack" aria-labelledby="bento-stats-heading">
      <h2 id="bento-stats-heading" class="sr-only">
        {m.passport.statsHeading}
      </h2>

      <div class="bento-toolbar">
        {/* biome-ignore lint/a11y/useSemanticElements: compact year switcher bar */}
        <div class="bento-year" role="group" aria-label={m.passport.identYear}>
          <button
            type="button"
            class="icon-btn bento-year-btn"
            onClick={() => prevYear !== null && onSelectYear(prevYear)}
            disabled={prevYear === null}
            aria-label={m.passport.yearPrev}
          >
            <ChevronLeftIcon />
          </button>
          <span class="bento-year-value mono" aria-live="polite" translate={false}>
            {year}
          </span>
          <button
            type="button"
            class="icon-btn bento-year-btn"
            onClick={() => nextYear !== null && onSelectYear(nextYear)}
            disabled={nextYear === null}
            aria-label={m.passport.yearNext}
          >
            <ChevronRightIcon />
          </button>
        </div>

        <button
          type="button"
          class="btn btn--secondary btn--compact bento-share-btn"
          onClick={onShare}
          disabled={sharing || map.flightCount === 0}
          aria-busy={sharing ? 'true' : undefined}
        >
          <ShareIcon />
          <span>{shareLabel}</span>
        </button>
      </div>

      {stats.flightCount === 0 ? (
        <div class="sheet empty-state">
          <p class="body-muted">{m.passport.statsEmpty}</p>
        </div>
      ) : (
        <>
          <dl class="bento-grid">
            <div class="bento-card bento-card--wide bento-card--hero">
              <dt class="bento-label">{m.passport.statDistance}</dt>
              <dd class="bento-hero-value mono" translate={false}>
                {formatDistanceKm(stats.totalKm, locale)}
              </dd>
              <dd class="bento-hero-sub">{formatEarthLaps(records.earthLaps, locale)}</dd>
            </div>

            <div class="bento-card">
              <dt class="bento-label">{m.passport.statHours}</dt>
              <dd class="bento-value mono" translate={false}>
                {formatDurationMs(stats.flightMs, locale)}
              </dd>
            </div>

            <div class="bento-card">
              <dt class="bento-label">{m.passport.statFlights}</dt>
              <dd class="bento-value mono" translate={false}>
                {stats.flightCount}
              </dd>
            </div>

            <div class="bento-card">
              <dt class="bento-label">{m.passport.statCountries}</dt>
              <dd class="bento-value mono" translate={false}>
                {stats.countries.length}
              </dd>
              {doc.countries.length > 0 && (
                <dd class="bento-flags-dd">
                  {/* biome-ignore lint/a11y/noRedundantRoles: Safari removes list semantics with list-style: none */}
                  <ul class="bento-flags" role="list" aria-label={m.passport.flagsHeading(year)}>
                    {doc.countries.slice(0, 6).map((code) => {
                      const emoji = flagEmoji(code);
                      const name = formatRegionName(code, locale);
                      return (
                        <li key={code}>
                          <span
                            class={emojiOk && emoji ? 'bento-flag' : 'bento-flag bento-flag--code'}
                            role="img"
                            aria-label={name}
                            title={name}
                            translate={false}
                          >
                            {emojiOk && emoji ? emoji : code}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </dd>
              )}
            </div>

            <div class="bento-card">
              <dt class="bento-label">{m.passport.statAirports}</dt>
              <dd class="bento-value mono" translate={false}>
                {map.airports.length}
              </dd>
            </div>

            <div class="bento-card bento-card--wide">
              <dt class="bento-label">{m.passport.statAirlines}</dt>
              <dd class="bento-airlines-row">
                <span class="bento-value mono" translate={false}>
                  {stats.airlines.length}
                </span>
                {stats.airlines.length > 0 && (
                  // biome-ignore lint/a11y/noRedundantRoles: Safari removes list semantics with list-style: none
                  <ul class="bento-airline-chips" role="list" aria-label={m.passport.airlinesHeading}>
                    {stats.airlines.slice(0, 6).map((airline) => (
                      <li key={airline.iata} class="bento-airline-chip mono" translate={false}>
                        <span>{airline.iata}</span>
                        <span class="bento-airline-chip-count">×{airline.flights}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </dd>
            </div>
          </dl>

          <section class="stack--tight" aria-labelledby="bento-records-heading">
            <h2 id="bento-records-heading" class="section-heading">
              {m.passport.recordsHeading}
            </h2>
            <dl class="bento-records">
              {records.longestFlight && (
                <div class="bento-card bento-record">
                  <dt class="bento-label">{m.passport.recordLongest}</dt>
                  <dd class="bento-record-route mono" translate={false}>
                    {records.longestFlight.originIata} → {records.longestFlight.destinationIata}
                  </dd>
                  <dd class="bento-record-metric mono" translate={false}>
                    {formatDistanceKm(records.longestFlight.distanceKm, locale)}
                  </dd>
                  <dd class="bento-record-meta">
                    <span class="mono" translate={false}>
                      {records.longestFlight.flightNumber}
                    </span>{' '}
                    · {formatIssueDate(records.longestFlight.flightDate, locale)}
                  </dd>
                </div>
              )}

              {records.shortestFlight && (
                <div class="bento-card bento-record">
                  <dt class="bento-label">{m.passport.recordShortest}</dt>
                  <dd class="bento-record-route mono" translate={false}>
                    {records.shortestFlight.originIata} → {records.shortestFlight.destinationIata}
                  </dd>
                  <dd class="bento-record-metric mono" translate={false}>
                    {formatDistanceKm(records.shortestFlight.distanceKm, locale)}
                  </dd>
                  <dd class="bento-record-meta">
                    <span class="mono" translate={false}>
                      {records.shortestFlight.flightNumber}
                    </span>{' '}
                    · {formatIssueDate(records.shortestFlight.flightDate, locale)}
                  </dd>
                </div>
              )}

              {records.topAirport && (
                <div class="bento-card bento-record">
                  <dt class="bento-label">{m.passport.recordTopAirport}</dt>
                  <dd class="bento-record-route mono" translate={false}>
                    {records.topAirport.iata}
                  </dd>
                  <dd class="bento-record-metric">{m.passport.airportVisits(records.topAirport.visits)}</dd>
                  {records.topAirport.city && <dd class="bento-record-meta">{records.topAirport.city}</dd>}
                </div>
              )}

              {records.topAirline && (
                <div class="bento-card bento-record">
                  <dt class="bento-label">{m.passport.recordTopAirline}</dt>
                  <dd class="bento-record-airline">
                    <span
                      class="airline-badge mono"
                      data-tone={airlineBadgeTone(records.topAirline.iata)}
                      aria-hidden="true"
                      translate={false}
                    >
                      {records.topAirline.iata}
                    </span>
                    <span class="bento-record-route">{records.topAirline.name ?? records.topAirline.iata}</span>
                  </dd>
                  <dd class="bento-record-metric">{m.passport.airlineFlights(records.topAirline.flights)}</dd>
                </div>
              )}
            </dl>
          </section>
        </>
      )}
    </section>
  );
}
