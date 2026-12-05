import type { ComponentChildren } from 'preact';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { computeFlightRecords } from '../../shared/flightRecords.ts';
import type { FlightList } from '../../shared/flights.ts';
import { formatRegionName } from '../../shared/i18n/index.ts';
import { computePassportStats } from '../../shared/passport.ts';
import { buildPassportDocument, flagEmoji, neighbourYear, resolveYear } from '../../shared/passportDocument.ts';
import type { MeResponse } from '../../shared/types.ts';
import { getJson } from '../api.ts';
import { CalendarIcon, ChevronLeftIcon, ChevronRightIcon, CloseIcon, ShareIcon } from '../components/Icons.tsx';
import { SegmentedControl } from '../components/SegmentedControl.tsx';
import { SplitFlap } from '../components/SplitFlap.tsx';
import { formatDistanceKm, formatDurationMs, formatIssueDate } from '../format.ts';
import { getActiveMessages, useLocale } from '../locale.ts';
import { Emblem } from '../passport/Emblem.tsx';
import { flagEmojiSupported } from '../passport/flags.ts';
import { readPassportOpen, writePassportOpen } from '../passport/openState.ts';
import { PassportDecor } from '../passport/PassportDecor.tsx';
import { PassportStatsView } from '../passport/PassportStatsView.tsx';
import { YearMapView } from '../passport/YearMapView.tsx';
import { renderYearMapPng } from '../passport/yearMapImage.ts';

/** Chiffres en gras, unités (km, h, min) en léger : « 35 186 km ». */
function StatValue({ text }: { text: string }) {
  const parts = text.split(/(\d(?:[\d\s\u00a0\u202f.,]*\d)?)/).filter((p) => p !== '');
  return (
    <>
      {parts.map((part, i) =>
        /\d/.test(part) ? (
          <span key={i}>{part}</span>
        ) : (
          <span key={i} class="pp-unit">
            {part}
          </span>
        ),
      )}
    </>
  );
}

function Field({ label, children }: { label: string; children: ComponentChildren }) {
  return (
    <div class="pp-field">
      <dt class="pp-label">{label}</dt>
      <dd class="pp-field-value">{children}</dd>
    </div>
  );
}

export function PassportScreen({ me }: { me: MeResponse | null }) {
  const { locale, m } = useLocale();
  const [data, setData] = useState<FlightList | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedYear, setSelectedYear] = useState<number | null>(null);
  const [view, setView] = useState<'passport' | 'stats'>('passport');
  const [sharing, setSharing] = useState(false);
  const [shareNote, setShareNote] = useState<string | null>(null);
  const [open, setOpen] = useState(readPassportOpen);
  const [opening, setOpening] = useState(false);
  const screenRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef<HTMLElement>(null);
  const coverRef = useRef<HTMLButtonElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const mounted = useRef(false);
  const openingTimer = useRef<number | null>(null);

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

  useEffect(
    () => () => {
      if (openingTimer.current !== null) window.clearTimeout(openingTimer.current);
    },
    [],
  );

  // Le focus suit l'ouverture (titre du document) et la fermeture (couverture), jamais au premier rendu.
  // En effet de mise en page : le focus bouge dans le même passage que le DOM, sans image intermédiaire où
  // le bouton « Refermer » (devenu inerte) l'aurait perdu au profit de <body>.
  useLayoutEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    if (open) titleRef.current?.focus({ preventScroll: true });
    else {
      coverRef.current?.focus({ preventScroll: true });
      coverRef.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [open]);

  const flights = useMemo(() => (data ? [...data.upcoming, ...data.past] : []), [data]);
  const yearLists = useMemo(() => {
    const { years, flownYears } = computePassportStats(flights);
    return { years, flownYears };
  }, [flights]);
  const { years } = yearLists;
  // par défaut : l'année la plus récente où l'on a réellement volé (pas une année qui ne compte qu'un vol annulé)
  const year = resolveYear(years, selectedYear ?? yearLists.flownYears[0] ?? null, new Date().getUTCFullYear());
  const doc = useMemo(
    () =>
      buildPassportDocument(flights, year, {
        displayName: me?.user.displayName,
        seed: me?.user.id,
        fallbackName: m.passport.travelerFallback,
      }),
    [flights, year, me, m],
  );
  const yearFlights = useMemo(
    () => flights.filter((f) => Number.parseInt(f.flightDate.slice(0, 4), 10) === year),
    [flights, year],
  );
  const records = useMemo(() => computeFlightRecords(yearFlights), [yearFlights]);
  const ownerLabel = doc.name;
  const prevYear = neighbourYear(years, year, 'prev');
  const nextYear = neighbourYear(years, year, 'next');
  const emojiOk = useMemo(() => flagEmojiSupported(), []);
  const { stats, map } = doc;

  function toggle(next: boolean): void {
    setOpen(next);
    writePassportOpen(next);
    // un seul minuteur à la fois : une ouverture rapide après une autre ne doit pas être écourtée par l'ancien
    if (openingTimer.current !== null) window.clearTimeout(openingTimer.current);
    openingTimer.current = null;
    setOpening(next);
    if (next) {
      openingTimer.current = window.setTimeout(() => {
        openingTimer.current = null;
        setOpening(false);
      }, 700);
    }
  }

  async function handleShare(): Promise<void> {
    if (sharing || map.flightCount === 0) return;
    setSharing(true);
    setShareNote(null);
    try {
      const distLabel = formatDistanceKm(map.totalKm, locale);
      const blob = await renderYearMapPng(doc, {
        root: pageRef.current ?? screenRef.current ?? document.documentElement,
        title: m.passport.docTitles.map((t) => t.text).join(' · '),
        subtitle: m.passport.docSubtitle,
        microText: m.passport.coverTag,
        flagsAsEmoji: emojiOk,
        stats: statCells.map(([value, label]) => ({ value, label })),
        flags: doc.countries.map((code) => ({ code, emoji: flagEmoji(code) })),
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
    [String(stats.flightCount), m.passport.statFlights],
    [formatDistanceKm(stats.totalKm, locale), m.passport.statDistance],
    [formatDurationMs(stats.flightMs, locale), m.passport.statHours],
    [String(map.airports.length), m.passport.statAirports],
    [String(stats.countries.length), m.passport.statCountries],
    [String(stats.airlines.length), m.passport.statAirlines],
  ] as const;

  const countryNames = doc.countries.map((code) => formatRegionName(code, locale));
  const noFlights = !loading && flights.length === 0;
  const showDocument = !(loading && !data) && !noFlights;
  // la page n'affiche que 4 chiffres ; les 6 de `statCells` restent ceux de l'image de partage
  const shownStats = [statCells[0], statCells[1], statCells[2], statCells[4]] as const;
  const hasNotes = stats.activeCount > 0 || stats.cancelledCount > 0 || stats.unlocalizedCount > 0;
  const shareLabel = sharing ? m.passport.shareBusy : m.passport.shareMap;
  const stripLabel = `${m.passport.flagsHeading(year)} · ${m.passport.airlinesHeading}`;
  const flapDigits = Math.min(Math.max(String(stats.flightCount).length, 2), 4);

  const viewOptions = [
    { value: 'passport' as const, label: m.passport.tabPassport },
    { value: 'stats' as const, label: m.passport.tabStats },
  ];

  return (
    <div ref={screenRef} class={open && view === 'passport' ? 'pp-screen is-open' : 'pp-screen'}>
      <h1 id="pp-title" class="sr-only">
        {m.passport.title}
      </h1>

      <SegmentedControl
        legend={m.passport.viewTabsLabel}
        options={viewOptions}
        value={view}
        onChange={setView}
        compact
      />

      {error && (
        <div class="notice-error notice-error--action" role="alert">
          <span>{error}</span>
          <button type="button" class="btn btn--secondary btn--compact" onClick={() => void load()}>
            {m.passport.retry}
          </button>
        </div>
      )}

      {shareNote && (
        <p class="pp-share-note" role="status" aria-live="polite">
          {shareNote}
        </p>
      )}

      {view === 'stats' ? (
        <PassportStatsView
          doc={doc}
          records={records}
          year={year}
          prevYear={prevYear}
          nextYear={nextYear}
          onSelectYear={setSelectedYear}
          emojiOk={emojiOk}
          loading={loading && !data}
          sharing={sharing}
          onShare={() => void handleShare()}
        />
      ) : (
        <section class={open ? 'pp is-open' : 'pp'} aria-labelledby="pp-title">
          <div
            class={['pp-book', open && 'is-open', opening && 'is-opening'].filter(Boolean).join(' ')}
            data-open={open ? 'true' : 'false'}
          >
            <article
              class="pp-page"
              id="pp-page"
              ref={pageRef}
              aria-labelledby="pp-doc-title"
              aria-busy={loading && !data ? 'true' : undefined}
              inert={!open}
            >
              <PassportDecor idPrefix="ppd" microText={m.passport.coverTag} />
              <div
                class={[
                  'pp-body',
                  showDocument ? 'pp-body--ready' : 'pp-body--empty',
                  showDocument && hasNotes && 'pp-body--notes',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                <header class="pp-head">
                  <Emblem class="pp-seal" />
                  <h2 id="pp-doc-title" class="pp-doc-title" tabIndex={-1} ref={titleRef}>
                    {m.passport.docTitles.map((t, i) => (
                      <span key={t.lang}>
                        {i > 0 && <span class="pp-sep"> · </span>}
                        <span lang={t.lang}>{t.text}</span>
                      </span>
                    ))}
                  </h2>
                  <p class="pp-subtitle sr-only">{m.passport.docSubtitle}</p>
                  <SplitFlap
                    value={String(Math.min(stats.flightCount, 9999)).padStart(flapDigits, '0')}
                    length={flapDigits}
                    size="sm"
                    align="right"
                    label={m.passport.flapCountLabel(stats.flightCount)}
                  />
                  <div class="pp-actions">
                    <button
                      type="button"
                      class="pp-act pp-act--share"
                      onClick={() => void handleShare()}
                      disabled={sharing || map.flightCount === 0}
                      aria-label={shareLabel}
                      aria-busy={sharing ? 'true' : undefined}
                      title={shareLabel}
                    >
                      <ShareIcon />
                    </button>
                    <a
                      href="/api/passport.ics"
                      download={m.passport.exportIcsFileName}
                      class="pp-act pp-act--ics"
                      aria-label={m.passport.exportIcsLabel(flights.length)}
                      title={m.passport.exportIcs}
                    >
                      <CalendarIcon />
                    </a>
                    <button
                      type="button"
                      class="pp-act pp-act--close"
                      onClick={() => toggle(false)}
                      aria-label={m.passport.closeLabel}
                      title={m.passport.closeButton}
                    >
                      <CloseIcon />
                    </button>
                  </div>
                </header>

                {loading && !data ? (
                  <p class="pp-note pp-empty" role="status" aria-live="polite">
                    {m.app.loading}
                  </p>
                ) : noFlights ? (
                  <div class="pp-empty">
                    <h3 class="pp-label">{m.passport.emptyTitle}</h3>
                    <p class="pp-note">{m.passport.emptyBody}</p>
                  </div>
                ) : (
                  <>
                    <dl class="pp-identity">
                      <div class="pp-field pp-field--name">
                        <dt class="pp-label sr-only">{m.passport.identName}</dt>
                        <dd class="pp-field-value">
                          <span class="pp-name" translate={false}>
                            {ownerLabel}
                          </span>
                        </dd>
                      </div>
                      <Field label={m.passport.identCountry}>
                        {doc.home ? (
                          <>
                            <span class="pp-mono" translate={false}>
                              {doc.home}
                            </span>{' '}
                            <span class="pp-muted">{formatRegionName(doc.home, locale)}</span>
                          </>
                        ) : (
                          <span aria-hidden="true">—</span>
                        )}
                      </Field>
                      <Field label={m.passport.identIssued}>
                        {doc.issued !== null ? (
                          <span class="pp-mono" translate={false}>
                            {formatIssueDate(doc.issued, locale)}
                          </span>
                        ) : (
                          <span aria-hidden="true">—</span>
                        )}
                      </Field>
                      <Field label={m.passport.identNumber}>
                        <span class="pp-mono" translate={false}>
                          {doc.docNumber}
                        </span>
                      </Field>
                    </dl>

                    <dl class="pp-stats">
                      {shownStats.map(([value, label]) => (
                        <div class="pp-stat" key={label}>
                          <dt class="pp-label">{label}</dt>
                          <dd class="pp-stat-value" translate={false}>
                            <StatValue text={value} />
                          </dd>
                        </div>
                      ))}
                    </dl>

                    <div class="pp-mapblock">
                      <div class="pp-mapcard">
                        {/* biome-ignore lint/a11y/useSemanticElements: un <fieldset> impose un cadre et une légende, ici un simple groupe de deux boutons */}
                        <div class="pp-year" role="group" aria-label={m.passport.identYear}>
                          <button
                            type="button"
                            class="pp-year-btn"
                            onClick={() => prevYear !== null && setSelectedYear(prevYear)}
                            disabled={prevYear === null}
                            aria-label={m.passport.yearPrev}
                          >
                            <ChevronLeftIcon />
                          </button>
                          <p class="pp-year-value" aria-live="polite">
                            {year}
                          </p>
                          <button
                            type="button"
                            class="pp-year-btn"
                            onClick={() => nextYear !== null && setSelectedYear(nextYear)}
                            disabled={nextYear === null}
                            aria-label={m.passport.yearNext}
                          >
                            <ChevronRightIcon />
                          </button>
                        </div>
                        <div class="pp-mapbox">
                          {map.flightCount === 0 ? (
                            <p class="pp-note pp-map-empty">{m.passport.mapEmpty}</p>
                          ) : (
                            <YearMapView
                              map={map}
                              label={m.passport.mapLabel(year)}
                              summary={m.passport.mapSummary(
                                year,
                                map.flightCount,
                                map.airports.length,
                                formatDistanceKm(map.totalKm, locale),
                              )}
                            />
                          )}
                        </div>
                      </div>
                      {hasNotes && (
                        <div class="pp-notes">
                          <span class="pp-notes-lead" aria-hidden="true">
                            {m.passport.notesLead}
                          </span>
                          {stats.activeCount > 0 && (
                            <span class="pp-note" title={m.passport.activeNote(stats.activeCount)}>
                              <span aria-hidden="true">{m.passport.activeShort(stats.activeCount)}</span>
                              <span class="sr-only">{m.passport.activeNote(stats.activeCount)}</span>
                            </span>
                          )}
                          {stats.cancelledCount > 0 && (
                            <span class="pp-note" title={m.passport.cancelledNote(stats.cancelledCount)}>
                              <span aria-hidden="true">{m.passport.cancelledShort(stats.cancelledCount)}</span>
                              <span class="sr-only">{m.passport.cancelledNote(stats.cancelledCount)}</span>
                            </span>
                          )}
                          {stats.unlocalizedCount > 0 && (
                            <span class="pp-note" title={m.passport.unlocalizedNote(stats.unlocalizedCount)}>
                              <span aria-hidden="true">{m.passport.unlocalizedShort(stats.unlocalizedCount)}</span>
                              <span class="sr-only">{m.passport.unlocalizedNote(stats.unlocalizedCount)}</span>
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    {/* biome-ignore lint/a11y/useSemanticElements: bande défilable au clavier, deux listes sous un même libellé */}
                    {/* biome-ignore lint/a11y/noNoninteractiveTabindex: bande défilable au clavier */}
                    <div class="pp-strip" role="group" tabIndex={0} aria-label={stripLabel}>
                      {doc.countries.length === 0 && stats.airlines.length === 0 ? (
                        <p class="pp-note">{m.passport.flagsNone}</p>
                      ) : (
                        <>
                          {doc.countries.length > 0 && (
                            // biome-ignore lint/a11y/noRedundantRoles: Safari retire la sémantique de liste avec list-style: none
                            <ul class="pp-flag-strip" role="list" aria-label={m.passport.flagsHeading(year)}>
                              {doc.countries.map((code, i) => {
                                const name = countryNames[i] ?? code;
                                const emoji = flagEmoji(code);
                                return (
                                  <li key={code}>
                                    <span
                                      class={emojiOk && emoji ? 'pp-flag' : 'pp-flag pp-flag--code'}
                                      role="img"
                                      aria-label={name}
                                      title={name}
                                      data-country={code}
                                      translate={false}
                                    >
                                      {emojiOk && emoji ? emoji : code}
                                    </span>
                                  </li>
                                );
                              })}
                            </ul>
                          )}
                          {stats.airlines.length > 0 && (
                            // biome-ignore lint/a11y/noRedundantRoles: Safari retire la sémantique de liste avec list-style: none
                            <ul class="pp-chips" role="list" aria-label={m.passport.airlinesHeading}>
                              {stats.airlines.map((airline) => {
                                const chipLabel = `${airline.name ? `${airline.name} (${airline.iata})` : airline.iata}, ${m.passport.airlineFlights(airline.flights)}`;
                                return (
                                  <li key={airline.iata}>
                                    <span
                                      class="pp-chip"
                                      role="img"
                                      aria-label={chipLabel}
                                      title={chipLabel}
                                      translate={false}
                                    >
                                      <span class="pp-mono pp-chip-code">{airline.iata}</span>
                                      <span class="pp-mono pp-muted">×{airline.flights}</span>
                                    </span>
                                  </li>
                                );
                              })}
                            </ul>
                          )}
                        </>
                      )}
                    </div>
                  </>
                )}

                <div class="pp-mrz" aria-hidden="true" title={m.passport.mrzNote}>
                  <span>{doc.mrz[0]}</span>
                  <span>{doc.mrz[1]}</span>
                </div>
                <p class="sr-only">{m.passport.mrzNote}</p>
              </div>
            </article>

            <div class="pp-shade" aria-hidden="true" />
            <div class="pp-cover" inert={open}>
              <button
                type="button"
                class="pp-cover-front"
                ref={coverRef}
                onClick={() => toggle(true)}
                aria-expanded={open}
                aria-controls="pp-page"
                aria-label={m.passport.coverOpenLabel(ownerLabel)}
              >
                <svg
                  class="pp-cover-art"
                  viewBox="0 0 300 420"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                  focusable="false"
                >
                  <defs>
                    <pattern id="ppc-grain" width="5" height="5" patternUnits="userSpaceOnUse">
                      <path class="pp-grain" d="M0 5L5 0M-1 1L1 -1M4 6L6 4" />
                    </pattern>
                  </defs>
                  <rect class="pp-leather" width="300" height="420" />
                  <rect width="300" height="420" fill="url(#ppc-grain)" />
                  <rect class="pp-frame" x="14" y="14" width="272" height="392" rx="10" />
                  <rect class="pp-frame pp-frame--thin" x="20" y="20" width="260" height="380" rx="6" />
                  <path
                    class="pp-frame pp-frame--thin"
                    d="M20 46q26 0 26-26M280 46q-26 0-26-26M20 374q26 0 26 26M280 374q-26 0-26 26"
                  />
                </svg>
                <span class="pp-cover-content" translate={false}>
                  <span class="pp-cover-tag">{m.passport.coverTag}</span>
                  <Emblem class="pp-cover-emblem" />
                  <span class="pp-cover-title">{m.passport.coverTitle}</span>
                  <span class="pp-cover-title-alt">{m.passport.coverTitleAlt}</span>
                  <span class="pp-cover-name">{ownerLabel}</span>
                </span>
                <span class="pp-cover-hint">
                  <span>{m.passport.coverOpenHint}</span>
                  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">
                    <path
                      d="M9 5l7 7-7 7"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                  </svg>
                </span>
              </button>
              <div class="pp-cover-back" aria-hidden="true" />
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
