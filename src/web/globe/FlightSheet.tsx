import { memo } from 'preact/compat';
import { useEffect, useState } from 'preact/hooks';
import { computeFlightProgress, formatProgressPercent, withLivePosition } from '../../shared/flightProgress.ts';
import { computeFlightTimeline, type Flight } from '../../shared/flights.ts';
import type { Locale, Messages } from '../../shared/i18n/index.ts';
import type { SheetSnap } from '../../shared/sheetSnap.ts';
import type { WeatherByAirport } from '../../shared/weather.ts';
import { getJson } from '../api.ts';
import { BottomSheet } from '../components/BottomSheet.tsx';
import { FlightPlaneIcon } from '../components/Icons.tsx';
import { SplitFlap } from '../components/SplitFlap.tsx';
import {
  flightStatusDisplay,
  formatAltitudeFt,
  formatClockTime,
  formatDayOffsetBadge,
  formatDelay,
  formatDistanceKm,
  formatDurationMs,
  formatFlightTime,
  formatObservedUtc,
  formatSpeedKt,
  formatUtcOffset,
  formatWeather,
  liveNote,
} from '../format.ts';
import { useLocale } from '../locale.ts';

const REFRESH_MS = 30_000;
const WEATHER_REFRESH_MS = 60_000;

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

function timeLeftLabel(
  phase: 'before' | 'airborne' | 'after',
  arrivalMs: number,
  nowMs: number,
  locale: Locale,
  m: Messages,
): string {
  if (phase === 'before') return m.globe.flight.notStarted;
  if (phase === 'after') return m.globe.flight.landed;
  return formatDurationMs(arrivalMs - nowMs, locale);
}

/** Latest METAR at both airports of a flight that has not landed. Nothing is shown when it is unavailable. */
function WeatherBlock({ flight, locale, m }: { flight: Flight; locale: Locale; m: Messages }) {
  const [weather, setWeather] = useState<WeatherByAirport | null>(null);
  const pending = flight.status === 'scheduled' || flight.status === 'active';
  const end = flight.divertedTo ?? flight.destination;
  const codes = `${flight.origin.iata},${end.iata}`;
  // A different flight starts from an empty block; a refresh of the same one keeps showing the last METAR.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `codes` is the trigger, not a value read here
  useEffect(() => setWeather(null), [codes]);
  // The server caches a METAR for 10 minutes, so reading it again every minute costs no NOAA request.
  useEffect(() => {
    if (!pending) return;
    const ac = new AbortController();
    const load = () =>
      getJson<WeatherByAirport>(`/api/weather?airports=${codes}`, ac.signal)
        .then((data) => !ac.signal.aborted && setWeather(data))
        .catch(() => {});
    void load();
    const id = window.setInterval(() => !document.hidden && void load(), WEATHER_REFRESH_MS);
    return () => {
      window.clearInterval(id);
      ac.abort();
    };
  }, [codes, pending]);

  const rows = [flight.origin.iata, end.iata].flatMap((iata) => {
    const obs = weather?.[iata];
    return obs ? [{ iata, obs }] : [];
  });
  if (rows.length === 0) return null;
  return (
    <section
      class="flight-sheet-card flight-sheet-weather"
      aria-label={m.globe.weather.title}
      data-testid="flight-weather"
    >
      <h3 class="flight-sheet-card-title">{m.globe.weather.title}</h3>
      <ul class="flight-sheet-weather-list">
        {rows.map(({ iata, obs }) => (
          <li key={iata}>
            <span class="mono flight-sheet-weather-code" translate={false}>
              {iata}
            </span>
            <span>{formatWeather(obs, locale)}</span>
            <span class="flight-sheet-weather-time mono" translate={false}>
              {m.globe.weather.observed(formatObservedUtc(obs.observedAt))}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Details of the open detent. Memoized: toggling the detent re-renders the sheet, not these rows. */
const FlightDetails = memo(function FlightDetails({
  flight,
  nowMs,
  locale,
  m,
}: {
  flight: Flight;
  nowMs: number;
  locale: Locale;
  m: Messages;
}) {
  const progress = withLivePosition(flight, computeFlightProgress(flight, nowMs), nowMs);
  const { live } = progress;
  const tracked = flight.status === 'active' || flight.status === 'landed';
  const end = flight.divertedTo ?? flight.destination;
  const offsetText = formatDayOffsetBadge(flight.arrivalDayOffset);
  const cancelled = flight.status === 'cancelled';
  const timeline = computeFlightTimeline(flight, progress);

  const depEffective = timeAt(progress.departureMs, flight.origin.tz);
  const depScheduled = formatFlightTime(flight.scheduledDeparture, flight.origin.tz);
  const arrEffective = timeAt(progress.arrivalMs, end.tz);
  const arrScheduled = formatFlightTime(flight.scheduledArrival, end.tz);

  const distanceLine =
    progress.phase === 'airborne'
      ? m.globe.flight.distanceFlown(
          formatDistanceKm(progress.flownKm, locale),
          formatDistanceKm(progress.remainingKm, locale),
        )
      : m.globe.flight.distanceTotal(formatDistanceKm(progress.totalKm, locale));

  const hasAircraftCard = Boolean(flight.aircraftType || flight.registration || live);

  return (
    <div class="flight-sheet-sections">
      <section class="flight-sheet-card flight-timeline-card" aria-label={m.globe.flight.timelineLabel}>
        <ol class="flight-timeline">
          {timeline.map((step) => (
            <li
              key={step.stage}
              class={`flight-timeline-step flight-timeline-step--${step.state}`}
              aria-current={step.state === 'current' ? 'step' : undefined}
            >
              <span class="flight-timeline-node" aria-hidden="true">
                <span class="flight-timeline-dot" />
              </span>
              <span class="flight-timeline-label">{m.globe.flight.timeline[step.stage]}</span>
            </li>
          ))}
        </ol>
      </section>

      <dl class="flight-sheet-card flight-sheet-grid">
        <div class="flight-sheet-leg">
          <dt>{m.globe.flight.departure}</dt>
          <dd>
            <SplitFlap value={flight.origin.iata} length={3} size="md" label={flight.origin.iata} />
            <span class="flight-sheet-time mono" translate={false}>
              {depEffective}
            </span>
            {depEffective !== depScheduled && (
              <span class="flight-sheet-sched mono">{m.globe.flight.scheduledTime(depScheduled)}</span>
            )}
            <span class="flight-sheet-place">
              {flight.origin.city} · {offsetAt(progress.departureMs, flight.origin.tz)}
            </span>
            {(flight.departureTerminal || flight.departureGate) && (
              <span class="flight-leg-meta mono">
                {flight.departureTerminal && (
                  <span class="flight-leg-chip">
                    {m.globe.flight.terminal} {flight.departureTerminal}
                  </span>
                )}
                {flight.departureGate && (
                  <span class="flight-leg-chip">
                    {m.globe.flight.gate} {flight.departureGate}
                  </span>
                )}
              </span>
            )}
          </dd>
        </div>

        <div class="flight-sheet-leg">
          <dt>{m.globe.flight.arrival}</dt>
          <dd>
            <SplitFlap value={end.iata} length={3} size="md" label={end.iata} />
            <span class="flight-sheet-time mono" translate={false}>
              {arrEffective}
              {offsetText && (
                <sup class="day-offset">
                  <span aria-hidden="true">{offsetText}</span>
                  <span class="sr-only"> ({m.flights.dayOffsetLabel(flight.arrivalDayOffset)})</span>
                </sup>
              )}
            </span>
            {arrEffective !== arrScheduled && (
              <span class="flight-sheet-sched mono">{m.globe.flight.scheduledTime(arrScheduled)}</span>
            )}
            <span class="flight-sheet-place">
              {end.city} · {offsetAt(progress.arrivalMs, end.tz)}
            </span>
            {(flight.arrivalTerminal || flight.arrivalGate) && (
              <span class="flight-leg-meta mono">
                {flight.arrivalTerminal && (
                  <span class="flight-leg-chip">
                    {m.globe.flight.terminal} {flight.arrivalTerminal}
                  </span>
                )}
                {flight.arrivalGate && (
                  <span class="flight-leg-chip">
                    {m.globe.flight.gate} {flight.arrivalGate}
                  </span>
                )}
              </span>
            )}
          </dd>
        </div>
      </dl>

      {!cancelled && (
        <dl class="flight-sheet-card flight-sheet-facts">
          <div>
            <dt>{m.globe.flight.distance}</dt>
            <dd class="mono" translate={false}>
              {distanceLine}
            </dd>
          </div>
          <div>
            <dt>{m.globe.flight.timeLeft}</dt>
            <dd class="mono" translate={false}>
              {timeLeftLabel(progress.phase, progress.arrivalMs, nowMs, locale, m)}
            </dd>
          </div>
          {tracked && (
            <div>
              <dt>{flight.status === 'landed' ? m.globe.flight.delayFinal : m.globe.flight.delayEstimated}</dt>
              <dd class="mono" translate={false}>
                {formatDelay(flight.delayMinutes, locale)}
              </dd>
            </div>
          )}
        </dl>
      )}

      {hasAircraftCard && (
        <section class="flight-sheet-card flight-aircraft-card" aria-label={m.globe.flight.aircraftTitle}>
          <h3 class="flight-sheet-card-title">{m.globe.flight.aircraftTitle}</h3>
          <dl class="flight-aircraft-grid">
            {flight.aircraftType && (
              <div>
                <dt>{m.globe.flight.aircraftType}</dt>
                <dd translate={false}>{flight.aircraftType}</dd>
              </div>
            )}
            {flight.registration && (
              <div>
                <dt>{m.globe.flight.registration}</dt>
                <dd class="mono" translate={false}>
                  {flight.registration}
                </dd>
              </div>
            )}
            {live && (
              <>
                <div>
                  <dt>{m.globe.flight.altitude}</dt>
                  <dd class="mono" translate={false}>
                    {formatAltitudeFt(live.altitudeFt, locale)}
                  </dd>
                </div>
                <div>
                  <dt>{m.globe.flight.groundSpeed}</dt>
                  <dd class="mono" translate={false}>
                    {formatSpeedKt(live.groundSpeedKt, locale)}
                  </dd>
                </div>
              </>
            )}
          </dl>
        </section>
      )}

      <WeatherBlock flight={flight} locale={locale} m={m} />
      <p class="body-muted flight-sheet-note">{live ? liveNote(live.source, locale) : m.globe.flight.estimateNote}</p>
    </div>
  );
});

export function FlightSheet({ flight, snap, onSnapChange, onClose, now = wallClock }: FlightSheetProps) {
  const { locale, m } = useLocale();
  const live = flight.status !== 'cancelled' && flight.status !== 'landed' && flight.status !== 'diverted';
  const nowMs = useNow(now, live);
  const progress = withLivePosition(flight, computeFlightProgress(flight, nowMs), nowMs);
  const status = flightStatusDisplay(flight, locale);
  const end = flight.divertedTo ?? flight.destination;
  const percent = formatProgressPercent(progress.fraction, locale);
  const cancelled = flight.status === 'cancelled';
  const positionLabel = progress.live ? m.globe.flight.live : m.globe.flight.estimatedPosition;
  const clampedFraction = Math.min(1, Math.max(0, progress.fraction));
  const remainingHero = timeLeftLabel(progress.phase, progress.arrivalMs, nowMs, locale, m);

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
          <div class="flight-sheet-live-activity">
            <div class="flight-sheet-route mono" translate={false}>
              <span class="flight-sheet-iata">{flight.origin.iata}</span>
              <div
                class="progress progress--plane"
                role="progressbar"
                aria-label={m.globe.flight.progressLabel}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(progress.fraction * 100)}
                aria-valuetext={cancelled ? status.label : `${percent}, ${positionLabel}`}
              >
                <div class="progress-fill" style={{ transform: `scaleX(${clampedFraction})` }} />
                {!cancelled && (
                  <span
                    class="progress-plane-carrier"
                    aria-hidden="true"
                    style={{ transform: `translateX(${(clampedFraction * 100).toFixed(2)}%)` }}
                  >
                    <span class="progress-plane">
                      <FlightPlaneIcon />
                    </span>
                  </span>
                )}
              </div>
              <span class="flight-sheet-iata">{end.iata}</span>
            </div>
            {!cancelled && (
              <span class="flight-sheet-countdown mono" translate={false}>
                {remainingHero}
              </span>
            )}
          </div>
          {cancelled ? null : (
            <p class="flight-sheet-estimate">
              <span class="mono flight-sheet-percent" data-testid="flight-progress" translate={false}>
                {percent}
              </span>
              {' · '}
              {progress.live ? (
                <>
                  <span class="live-badge" data-testid="flight-live">
                    <span class="live-dot" aria-hidden="true" />
                    {m.globe.flight.live}
                  </span>
                  {' · '}
                  <time class="mono" translate={false} dateTime={progress.live.observedAt}>
                    {m.globe.flight.liveUpdated(formatClockTime(Date.parse(progress.live.observedAt), locale))}
                  </time>
                </>
              ) : (
                m.globe.flight.estimatedPosition
              )}
            </p>
          )}
        </div>
      }
    >
      <FlightDetails flight={flight} nowMs={nowMs} locale={locale} m={m} />
    </BottomSheet>
  );
}
