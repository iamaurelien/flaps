import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { AirportRef, DayOffset, Flight, FlightInput, RouteLookup } from '../../shared/flights.ts';
import { haversineKm } from '../../shared/geo.ts';
import { inferArrival, zonedToUtc } from '../../shared/time.ts';
import { isFlightDate, isIata, isTime, parseFlightNumber, parseOptionalMeta } from '../../shared/validate.ts';
import { ApiError, getJson, postJson } from '../api.ts';
import { BackIcon, ScanIcon, SearchIcon } from '../components/Icons.tsx';
import {
  formatDayOffsetBadge,
  formatDistanceKm,
  formatDurationMs,
  formatLocalDateHeading,
  formatUtcOffset,
} from '../format.ts';
import { useLocale } from '../locale.ts';
import { routeHref } from '../router.ts';

/** Fields pre-filled from a boarding pass. Held in memory by the App only, never persisted. */
export interface AddFlightPrefill {
  flightNumber: string;
  date: string;
  origin: string;
  destination: string;
  detail: string;
}

export interface AddFlightScreenProps {
  prefill: AddFlightPrefill | null;
  onFlightAdded: (flight: Flight) => void;
}

type FieldKey =
  | 'flightNumber'
  | 'date'
  | 'origin'
  | 'destination'
  | 'departureTime'
  | 'arrivalTime'
  | 'departureTerminal'
  | 'departureGate'
  | 'arrivalTerminal'
  | 'arrivalGate'
  | 'aircraftType'
  | 'registration';
type FieldErrorMap = Partial<Record<FieldKey, string | undefined>>;

interface AirportFieldProps {
  id: string;
  label: string;
  placeholder: string;
  value: string;
  resolved: AirportRef | null;
  error: string | undefined;
  dateMs: number;
  onChange: (raw: string, resolved: AirportRef | null) => void;
}

function AirportField({ id, label, placeholder, value, resolved, error, dateMs, onChange }: AirportFieldProps) {
  const [suggestions, setSuggestions] = useState<AirportRef[]>([]);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const q = value.trim();
    if (q.length < 2 || (resolved && q.toUpperCase() === resolved.iata)) {
      setSuggestions([]);
      return;
    }
    const ctrl = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        if (isIata(q.toUpperCase())) {
          const exact = await getJson<AirportRef>(`/api/airports/${q.toUpperCase()}`, ctrl.signal);
          onChange(exact.iata, exact);
          setSuggestions([]);
          setOpen(false);
          return;
        }
        const list = await getJson<AirportRef[]>(`/api/airports?q=${encodeURIComponent(q)}`, ctrl.signal);
        setSuggestions(list.slice(0, 5));
        setOpen(list.length > 0);
      } catch {
        // Ignore aborted or not-found queries while typing.
        if (!ctrl.signal.aborted) setSuggestions([]);
      }
    }, 180);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [value, resolved, onChange]);

  const hintId = `${id}-hint`;
  const errId = `${id}-error`;
  const listId = `${id}-suggestions`;
  const hasOpenList = open && suggestions.length > 0;
  const describedBy = [resolved ? hintId : '', error ? errId : ''].filter(Boolean).join(' ') || undefined;

  return (
    <div class="field">
      <label class="field-label" for={id}>
        {label}
      </label>
      <input
        id={id}
        name={id}
        type="text"
        role="combobox"
        aria-autocomplete="list"
        class="field-input mono"
        value={value}
        placeholder={placeholder}
        autoCapitalize="characters"
        autoComplete="off"
        spellcheck={false}
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={describedBy}
        aria-expanded={hasOpenList}
        aria-controls={hasOpenList ? listId : undefined}
        onInput={(e) => {
          const next = (e.currentTarget as HTMLInputElement).value;
          onChange(next, resolved && next.trim().toUpperCase() === resolved.iata ? resolved : null);
        }}
        onFocus={() => {
          if (suggestions.length > 0) setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && open) {
            e.preventDefault();
            setOpen(false);
          }
        }}
      />
      {resolved && (
        <p id={hintId} class="field-hint" aria-live="polite">
          {resolved.city} · {resolved.name} ·{' '}
          <span class="mono" translate={false}>
            {formatUtcOffset(dateMs, resolved.tz)}
          </span>
        </p>
      )}
      {error && (
        <p id={errId} class="field-error" role="alert">
          {error}
        </p>
      )}
      {hasOpenList && (
        <ul id={listId} class="airport-suggestions" aria-label={label}>
          {suggestions.map((a) => (
            <li key={a.iata}>
              <button
                type="button"
                class="airport-suggestion-btn"
                onClick={() => {
                  onChange(a.iata, a);
                  setSuggestions([]);
                  setOpen(false);
                }}
              >
                <span class="mono airport-suggestion-code" translate={false}>
                  {a.iata}
                </span>
                <span class="airport-suggestion-meta">
                  {a.city} — {a.name}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function defaultDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function shiftIsoDate(isoDate: string, days: number): string {
  const ms = Date.parse(`${isoDate}T12:00:00Z`);
  if (Number.isNaN(ms)) return isoDate;
  return new Date(ms + days * 86_400_000).toISOString().slice(0, 10);
}

export function AddFlightScreen({ prefill, onFlightAdded }: AddFlightScreenProps) {
  const { locale, m } = useLocale();
  const [flightNumber, setFlightNumber] = useState(prefill?.flightNumber ?? '');
  const [date, setDate] = useState(prefill?.date ?? defaultDate());
  const [originInput, setOriginInput] = useState(prefill?.origin ?? '');
  const [originRef, setOriginRef] = useState<AirportRef | null>(null);
  const [destInput, setDestInput] = useState(prefill?.destination ?? '');
  const [destRef, setDestRef] = useState<AirportRef | null>(null);
  const [depTime, setDepTime] = useState('');
  const [arrTime, setArrTime] = useState('');
  const [dayOffset, setDayOffset] = useState<DayOffset | 'auto'>('auto');
  const [depTerminal, setDepTerminal] = useState('');
  const [depGate, setDepGate] = useState('');
  const [arrTerminal, setArrTerminal] = useState('');
  const [arrGate, setArrGate] = useState('');
  const [aircraftType, setAircraftType] = useState('');
  const [registration, setRegistration] = useState('');

  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupStatus, setLookupStatus] = useState<{ tone: 'ok' | 'neutral'; text: string } | null>(null);
  const [submitBusy, setSubmitBusy] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrorMap>({});
  const [formError, setFormError] = useState<string | null>(null);

  const formRef = useRef<HTMLFormElement>(null);

  const dateMs = useMemo(() => {
    const parsed = Date.parse(`${date}T12:00:00Z`);
    return Number.isNaN(parsed) ? Date.now() : parsed;
  }, [date]);

  const preview = useMemo(() => {
    if (!originRef || !destRef || originRef.iata === destRef.iata) return null;
    if (!isFlightDate(date) || !isTime(depTime) || !isTime(arrTime)) return null;
    const dep = zonedToUtc(date, depTime, originRef.tz);
    if (!dep.ok) return { error: m.addFlight.errors.nonexistentLocalTime };
    const arr = inferArrival(dep.utcMs, date, arrTime, destRef.tz, dayOffset === 'auto' ? undefined : dayOffset);
    if (!arr.ok) {
      return {
        error:
          arr.error === 'nonexistent_local_time'
            ? m.addFlight.errors.nonexistentLocalTime
            : m.addFlight.errors.invalidDuration,
      };
    }
    const km = haversineKm(originRef.lat, originRef.lon, destRef.lat, destRef.lon);
    const arrDateStr = formatLocalDateHeading(shiftIsoDate(date, arr.dayOffset), locale);
    const offsetBadge = formatDayOffsetBadge(arr.dayOffset);
    const durStr = formatDurationMs(arr.utcMs - dep.utcMs, locale);
    return {
      text: `${m.addFlight.previewArrivalPrefix} ${arrDateStr}${offsetBadge ? ` (${offsetBadge})` : ''} · ${durStr} · ${formatDistanceKm(km, locale)}`,
    };
  }, [originRef, destRef, date, depTime, arrTime, dayOffset, locale, m]);

  function focusFirstInvalid(errors: FieldErrorMap): void {
    const order: FieldKey[] = [
      'flightNumber',
      'date',
      'origin',
      'destination',
      'departureTime',
      'arrivalTime',
      'departureTerminal',
      'departureGate',
      'arrivalTerminal',
      'arrivalGate',
      'aircraftType',
      'registration',
    ];
    const first = order.find((k) => errors[k]);
    if (first) {
      formRef.current?.querySelector<HTMLElement>(`#${first}`)?.focus();
    }
  }

  async function handleLookup(): Promise<void> {
    const parsed = parseFlightNumber(flightNumber);
    if (!parsed) {
      const next = { ...fieldErrors, flightNumber: m.addFlight.errors.flightNumber };
      setFieldErrors(next);
      focusFirstInvalid(next);
      return;
    }
    setFlightNumber(parsed);
    setFieldErrors((prev) => ({ ...prev, flightNumber: undefined }));
    setLookupBusy(true);
    setLookupStatus(null);
    try {
      const route = await getJson<RouteLookup>(`/api/lookup/flight?number=${encodeURIComponent(parsed)}`);
      if (route.origin) {
        setOriginInput(route.origin.iata);
        setOriginRef(route.origin);
      }
      if (route.destination) {
        setDestInput(route.destination.iata);
        setDestRef(route.destination);
      }
      if (route.aircraftType && !aircraftType.trim()) {
        setAircraftType(route.aircraftType);
      }
      if (route.registration && !registration.trim()) {
        setRegistration(route.registration);
      }
      setLookupStatus({
        tone: 'ok',
        text: m.addFlight.lookupFound(route.origin?.iata ?? '—', route.destination?.iata ?? '—', route.airline.name),
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setLookupStatus({ tone: 'neutral', text: m.addFlight.lookupNotFound });
      } else {
        setLookupStatus({ tone: 'neutral', text: m.addFlight.lookupUnavailable });
      }
    } finally {
      setLookupBusy(false);
    }
  }

  async function handleSubmit(e: Event): Promise<void> {
    e.preventDefault();
    setFormError(null);

    const parsedNum = parseFlightNumber(flightNumber);
    const originCode = (originRef?.iata ?? originInput.trim()).toUpperCase();
    const destCode = (destRef?.iata ?? destInput.trim()).toUpperCase();
    const parsedDepTerminal = parseOptionalMeta(depTerminal, 'terminal');
    const parsedDepGate = parseOptionalMeta(depGate, 'gate');
    const parsedArrTerminal = parseOptionalMeta(arrTerminal, 'terminal');
    const parsedArrGate = parseOptionalMeta(arrGate, 'gate');
    const parsedAircraft = parseOptionalMeta(aircraftType, 'aircraft');
    const parsedReg = parseOptionalMeta(registration, 'registration');

    const errors: Partial<Record<FieldKey, string>> = {};
    if (!parsedNum) errors.flightNumber = m.addFlight.errors.flightNumber;
    if (!isFlightDate(date)) errors.date = m.addFlight.errors.date;
    if (!isIata(originCode)) errors.origin = m.addFlight.errors.origin;
    if (!isIata(destCode)) errors.destination = m.addFlight.errors.destination;
    else if (originCode === destCode) errors.destination = m.addFlight.errors.sameAsOrigin;
    if (!isTime(depTime)) errors.departureTime = m.addFlight.errors.departureTime;
    if (!isTime(arrTime)) errors.arrivalTime = m.addFlight.errors.arrivalTime;
    if (!parsedDepTerminal.ok) errors.departureTerminal = m.addFlight.errors.metadata;
    if (!parsedDepGate.ok) errors.departureGate = m.addFlight.errors.metadata;
    if (!parsedArrTerminal.ok) errors.arrivalTerminal = m.addFlight.errors.metadata;
    if (!parsedArrGate.ok) errors.arrivalGate = m.addFlight.errors.metadata;
    if (!parsedAircraft.ok) errors.aircraftType = m.addFlight.errors.metadata;
    if (!parsedReg.ok) errors.registration = m.addFlight.errors.metadata;

    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      focusFirstInvalid(errors);
      return;
    }

    setFieldErrors({});
    setSubmitBusy(true);
    try {
      const payload: FlightInput = {
        flightNumber: parsedNum as string,
        date,
        origin: originCode,
        destination: destCode,
        departureTime: depTime,
        arrivalTime: arrTime,
        ...(dayOffset !== 'auto' ? { arrivalDayOffset: dayOffset } : {}),
        ...(parsedDepTerminal.ok && parsedDepTerminal.value ? { departureTerminal: parsedDepTerminal.value } : {}),
        ...(parsedDepGate.ok && parsedDepGate.value ? { departureGate: parsedDepGate.value } : {}),
        ...(parsedArrTerminal.ok && parsedArrTerminal.value ? { arrivalTerminal: parsedArrTerminal.value } : {}),
        ...(parsedArrGate.ok && parsedArrGate.value ? { arrivalGate: parsedArrGate.value } : {}),
        ...(parsedAircraft.ok && parsedAircraft.value ? { aircraftType: parsedAircraft.value } : {}),
        ...(parsedReg.ok && parsedReg.value ? { registration: parsedReg.value } : {}),
      };
      const created = await postJson<Flight>('/api/flights', payload);
      onFlightAdded(created);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === 'duplicate') {
          setFormError(m.addFlight.errors.duplicate);
        } else if (err.code === 'nonexistent_local_time') {
          const next: Partial<Record<FieldKey, string>> = {};
          if (err.fields?.departureTime) next.departureTime = m.addFlight.errors.nonexistentLocalTime;
          if (err.fields?.arrivalTime) next.arrivalTime = m.addFlight.errors.nonexistentLocalTime;
          setFieldErrors(next);
          setFormError(m.addFlight.errors.nonexistentLocalTime);
          focusFirstInvalid(next);
        } else if (err.code === 'invalid_duration') {
          const next = { arrivalTime: m.addFlight.errors.invalidDuration };
          setFieldErrors(next);
          setFormError(m.addFlight.errors.invalidDuration);
          focusFirstInvalid(next);
        } else if (err.code === 'unknown_airport') {
          const next: Partial<Record<FieldKey, string>> = {};
          if (err.fields?.origin) next.origin = m.addFlight.errors.unknownAirport;
          if (err.fields?.destination) next.destination = m.addFlight.errors.unknownAirport;
          setFieldErrors(next);
          setFormError(m.addFlight.errors.unknownAirport);
          focusFirstInvalid(next);
        } else {
          setFormError(m.addFlight.errors.generic);
        }
      } else {
        setFormError(m.addFlight.errors.generic);
      }
    } finally {
      setSubmitBusy(false);
    }
  }

  return (
    <div class="stack">
      <header class="screen-header">
        <a href={routeHref('flights')} class="back-link" aria-label={m.addFlight.backLabel}>
          <BackIcon />
        </a>
        <h1 class="screen-title screen-title--grow">{m.addFlight.title}</h1>
      </header>

      <form ref={formRef} class="stack" onSubmit={handleSubmit} noValidate>
        {formError && (
          <p class="notice-error" role="alert">
            {formError}
          </p>
        )}

        <section class="sheet">
          <div class="field-grid field-grid--date">
            <div class="field">
              <label class="field-label" for="flightNumber">
                {m.addFlight.flightNumberLabel}
              </label>
              <input
                id="flightNumber"
                name="flightNumber"
                type="text"
                class="field-input mono"
                value={flightNumber}
                placeholder={m.addFlight.flightNumberPlaceholder}
                autoCapitalize="characters"
                autoComplete="off"
                enterKeyHint="search"
                spellcheck={false}
                aria-invalid={fieldErrors.flightNumber ? 'true' : undefined}
                aria-describedby={fieldErrors.flightNumber ? 'flightNumber-error' : undefined}
                onInput={(e) => {
                  setFlightNumber((e.currentTarget as HTMLInputElement).value);
                  if (fieldErrors.flightNumber) setFieldErrors((p) => ({ ...p, flightNumber: undefined }));
                }}
              />
              {fieldErrors.flightNumber && (
                <p id="flightNumber-error" class="field-error" role="alert">
                  {fieldErrors.flightNumber}
                </p>
              )}
            </div>

            <div class="field">
              <label class="field-label" for="date">
                {m.addFlight.dateLabel}
              </label>
              <input
                id="date"
                name="date"
                type="date"
                class="field-input mono"
                value={date}
                aria-invalid={fieldErrors.date ? 'true' : undefined}
                aria-describedby={fieldErrors.date ? 'date-error' : undefined}
                onInput={(e) => {
                  setDate((e.currentTarget as HTMLInputElement).value);
                  if (fieldErrors.date) setFieldErrors((p) => ({ ...p, date: undefined }));
                }}
              />
              {fieldErrors.date && (
                <p id="date-error" class="field-error" role="alert">
                  {fieldErrors.date}
                </p>
              )}
            </div>
          </div>

          <button
            type="button"
            class="btn btn--secondary"
            disabled={lookupBusy || submitBusy}
            onClick={() => void handleLookup()}
          >
            <SearchIcon />
            <span>{lookupBusy ? m.addFlight.lookupBusy : m.addFlight.lookupButton}</span>
          </button>

          {lookupStatus && (
            <p class={`lookup-status lookup-status--${lookupStatus.tone}`} aria-live="polite">
              {lookupStatus.text}
            </p>
          )}

          {prefill && (
            <p class="lookup-status lookup-status--ok" aria-live="polite">
              {prefill.detail}
            </p>
          )}

          <a href={routeHref('flights-bcbp')} class="btn btn--secondary">
            <ScanIcon />
            <span>{m.addFlight.importButton}</span>
          </a>
        </section>

        <section class="sheet">
          <AirportField
            id="origin"
            label={m.addFlight.originLabel}
            placeholder={m.addFlight.originPlaceholder}
            value={originInput}
            resolved={originRef}
            error={fieldErrors.origin}
            dateMs={dateMs}
            onChange={(raw, ref) => {
              setOriginInput(raw);
              setOriginRef(ref);
              if (fieldErrors.origin) setFieldErrors((p) => ({ ...p, origin: undefined }));
            }}
          />

          <AirportField
            id="destination"
            label={m.addFlight.destinationLabel}
            placeholder={m.addFlight.destinationPlaceholder}
            value={destInput}
            resolved={destRef}
            error={fieldErrors.destination}
            dateMs={dateMs}
            onChange={(raw, ref) => {
              setDestInput(raw);
              setDestRef(ref);
              if (fieldErrors.destination) setFieldErrors((p) => ({ ...p, destination: undefined }));
            }}
          />

          <div class="field-grid">
            <div class="field">
              <label class="field-label" for="departureTime">
                {m.addFlight.departureTimeLabel(originRef?.iata ?? null)}
              </label>
              <input
                id="departureTime"
                name="departureTime"
                type="time"
                class="field-input mono"
                value={depTime}
                aria-invalid={fieldErrors.departureTime ? 'true' : undefined}
                aria-describedby={fieldErrors.departureTime ? 'departureTime-error' : undefined}
                onInput={(e) => {
                  setDepTime((e.currentTarget as HTMLInputElement).value);
                  if (fieldErrors.departureTime) setFieldErrors((p) => ({ ...p, departureTime: undefined }));
                }}
              />
              {fieldErrors.departureTime && (
                <p id="departureTime-error" class="field-error" role="alert">
                  {fieldErrors.departureTime}
                </p>
              )}
            </div>

            <div class="field">
              <label class="field-label" for="arrivalTime">
                {m.addFlight.arrivalTimeLabel(destRef?.iata ?? null)}
              </label>
              <input
                id="arrivalTime"
                name="arrivalTime"
                type="time"
                class="field-input mono"
                value={arrTime}
                aria-invalid={fieldErrors.arrivalTime ? 'true' : undefined}
                aria-describedby={fieldErrors.arrivalTime ? 'arrivalTime-error' : undefined}
                onInput={(e) => {
                  setArrTime((e.currentTarget as HTMLInputElement).value);
                  if (fieldErrors.arrivalTime) setFieldErrors((p) => ({ ...p, arrivalTime: undefined }));
                }}
              />
              {fieldErrors.arrivalTime && (
                <p id="arrivalTime-error" class="field-error" role="alert">
                  {fieldErrors.arrivalTime}
                </p>
              )}
            </div>
          </div>

          {preview && (
            <div class={preview.error ? 'field-error' : 'flight-preview'} aria-live="polite">
              {preview.error ?? preview.text}
            </div>
          )}

          <details class="offset-details">
            <summary class="offset-summary">
              {m.addFlight.dayOffsetSummary} (
              {dayOffset === 'auto' ? m.addFlight.dayOffsetAuto : formatDayOffsetBadge(dayOffset) || '0'})
            </summary>
            <div class="offset-options">
              {(['auto', -1, 0, 1, 2] as const).map((opt) => (
                <button
                  key={String(opt)}
                  type="button"
                  class="btn-inline"
                  aria-pressed={dayOffset === opt}
                  onClick={() => setDayOffset(opt)}
                >
                  {opt === 'auto'
                    ? m.addFlight.dayOffsetAuto
                    : m.addFlight.dayOffsetOptions[String(opt) as '-1' | '0' | '1' | '2']}
                </button>
              ))}
            </div>
          </details>

          <details
            class="offset-details"
            open={Boolean(
              fieldErrors.departureTerminal ||
                fieldErrors.departureGate ||
                fieldErrors.arrivalTerminal ||
                fieldErrors.arrivalGate ||
                fieldErrors.aircraftType ||
                fieldErrors.registration,
            )}
          >
            <summary class="offset-summary">{m.addFlight.detailsSummary}</summary>
            <div class="metadata-fields">
              <div class="field-grid">
                <div class="field">
                  <label class="field-label" for="departureTerminal">
                    {m.addFlight.departureTerminalLabel}
                  </label>
                  <input
                    id="departureTerminal"
                    name="departureTerminal"
                    type="text"
                    maxLength={16}
                    class="field-input mono"
                    value={depTerminal}
                    placeholder={m.addFlight.departureTerminalPlaceholder}
                    autoCapitalize="characters"
                    autoComplete="off"
                    spellcheck={false}
                    aria-invalid={fieldErrors.departureTerminal ? 'true' : undefined}
                    aria-describedby={fieldErrors.departureTerminal ? 'departureTerminal-error' : undefined}
                    onInput={(e) => {
                      setDepTerminal((e.currentTarget as HTMLInputElement).value);
                      if (fieldErrors.departureTerminal) {
                        setFieldErrors((p) => ({ ...p, departureTerminal: undefined }));
                      }
                    }}
                  />
                  {fieldErrors.departureTerminal && (
                    <p id="departureTerminal-error" class="field-error" role="alert">
                      {fieldErrors.departureTerminal}
                    </p>
                  )}
                </div>

                <div class="field">
                  <label class="field-label" for="departureGate">
                    {m.addFlight.departureGateLabel}
                  </label>
                  <input
                    id="departureGate"
                    name="departureGate"
                    type="text"
                    maxLength={16}
                    class="field-input mono"
                    value={depGate}
                    placeholder={m.addFlight.departureGatePlaceholder}
                    autoCapitalize="characters"
                    autoComplete="off"
                    spellcheck={false}
                    aria-invalid={fieldErrors.departureGate ? 'true' : undefined}
                    aria-describedby={fieldErrors.departureGate ? 'departureGate-error' : undefined}
                    onInput={(e) => {
                      setDepGate((e.currentTarget as HTMLInputElement).value);
                      if (fieldErrors.departureGate) setFieldErrors((p) => ({ ...p, departureGate: undefined }));
                    }}
                  />
                  {fieldErrors.departureGate && (
                    <p id="departureGate-error" class="field-error" role="alert">
                      {fieldErrors.departureGate}
                    </p>
                  )}
                </div>
              </div>

              <div class="field-grid">
                <div class="field">
                  <label class="field-label" for="arrivalTerminal">
                    {m.addFlight.arrivalTerminalLabel}
                  </label>
                  <input
                    id="arrivalTerminal"
                    name="arrivalTerminal"
                    type="text"
                    maxLength={16}
                    class="field-input mono"
                    value={arrTerminal}
                    placeholder={m.addFlight.arrivalTerminalPlaceholder}
                    autoCapitalize="characters"
                    autoComplete="off"
                    spellcheck={false}
                    aria-invalid={fieldErrors.arrivalTerminal ? 'true' : undefined}
                    aria-describedby={fieldErrors.arrivalTerminal ? 'arrivalTerminal-error' : undefined}
                    onInput={(e) => {
                      setArrTerminal((e.currentTarget as HTMLInputElement).value);
                      if (fieldErrors.arrivalTerminal) setFieldErrors((p) => ({ ...p, arrivalTerminal: undefined }));
                    }}
                  />
                  {fieldErrors.arrivalTerminal && (
                    <p id="arrivalTerminal-error" class="field-error" role="alert">
                      {fieldErrors.arrivalTerminal}
                    </p>
                  )}
                </div>

                <div class="field">
                  <label class="field-label" for="arrivalGate">
                    {m.addFlight.arrivalGateLabel}
                  </label>
                  <input
                    id="arrivalGate"
                    name="arrivalGate"
                    type="text"
                    maxLength={16}
                    class="field-input mono"
                    value={arrGate}
                    placeholder={m.addFlight.arrivalGatePlaceholder}
                    autoCapitalize="characters"
                    autoComplete="off"
                    spellcheck={false}
                    aria-invalid={fieldErrors.arrivalGate ? 'true' : undefined}
                    aria-describedby={fieldErrors.arrivalGate ? 'arrivalGate-error' : undefined}
                    onInput={(e) => {
                      setArrGate((e.currentTarget as HTMLInputElement).value);
                      if (fieldErrors.arrivalGate) setFieldErrors((p) => ({ ...p, arrivalGate: undefined }));
                    }}
                  />
                  {fieldErrors.arrivalGate && (
                    <p id="arrivalGate-error" class="field-error" role="alert">
                      {fieldErrors.arrivalGate}
                    </p>
                  )}
                </div>
              </div>

              <div class="field-grid">
                <div class="field">
                  <label class="field-label" for="aircraftType">
                    {m.addFlight.aircraftTypeLabel}
                  </label>
                  <input
                    id="aircraftType"
                    name="aircraftType"
                    type="text"
                    maxLength={40}
                    class="field-input"
                    value={aircraftType}
                    placeholder={m.addFlight.aircraftTypePlaceholder}
                    autoComplete="off"
                    spellcheck={false}
                    aria-invalid={fieldErrors.aircraftType ? 'true' : undefined}
                    aria-describedby={fieldErrors.aircraftType ? 'aircraftType-error' : undefined}
                    onInput={(e) => {
                      setAircraftType((e.currentTarget as HTMLInputElement).value);
                      if (fieldErrors.aircraftType) setFieldErrors((p) => ({ ...p, aircraftType: undefined }));
                    }}
                  />
                  {fieldErrors.aircraftType && (
                    <p id="aircraftType-error" class="field-error" role="alert">
                      {fieldErrors.aircraftType}
                    </p>
                  )}
                </div>

                <div class="field">
                  <label class="field-label" for="registration">
                    {m.addFlight.registrationLabel}
                  </label>
                  <input
                    id="registration"
                    name="registration"
                    type="text"
                    maxLength={16}
                    class="field-input mono"
                    value={registration}
                    placeholder={m.addFlight.registrationPlaceholder}
                    autoCapitalize="characters"
                    autoComplete="off"
                    spellcheck={false}
                    aria-invalid={fieldErrors.registration ? 'true' : undefined}
                    aria-describedby={fieldErrors.registration ? 'registration-error' : undefined}
                    onInput={(e) => {
                      setRegistration((e.currentTarget as HTMLInputElement).value);
                      if (fieldErrors.registration) setFieldErrors((p) => ({ ...p, registration: undefined }));
                    }}
                  />
                  {fieldErrors.registration && (
                    <p id="registration-error" class="field-error" role="alert">
                      {fieldErrors.registration}
                    </p>
                  )}
                </div>
              </div>
            </div>
          </details>
        </section>

        <button type="submit" class="btn btn--primary" disabled={submitBusy}>
          {submitBusy ? m.addFlight.submitBusy : m.addFlight.submitButton}
        </button>
      </form>
    </div>
  );
}
