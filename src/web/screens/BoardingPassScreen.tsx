import { useEffect, useRef, useState } from 'preact/hooks';
import { BCBP_MAX_LENGTH, type BcbpError, parseBcbp } from '../../shared/bcbp.ts';
import type { Locale, Messages } from '../../shared/i18n/index.ts';
import { parseFlightNumber } from '../../shared/validate.ts';
import {
  BOARDING_PASS_FORMATS,
  barcodeDetectorConstructor,
  type CameraFailure,
  cameraFailure,
  scanSupport,
  waitForBarcode,
} from '../bcbpScan.ts';
import { BackIcon, ScanIcon } from '../components/Icons.tsx';
import { formatLocalDateHeading } from '../format.ts';
import { getActiveLocale, getActiveMessages, useLocale } from '../locale.ts';
import { routeHref } from '../router.ts';
import type { AddFlightPrefill } from './AddFlightScreen.tsx';

export interface BoardingPassScreenProps {
  onParsed: (prefill: AddFlightPrefill) => void;
}

type ScanState = 'idle' | 'scanning' | { failed: CameraFailure };
type BcbpOutcome = { prefill: AddFlightPrefill } | { error: string };

function errorMessage(error: BcbpError, m: Messages): string {
  switch (error.code) {
    case 'empty':
      return m.boardingPass.errors.empty;
    case 'format':
      return m.boardingPass.errors.format;
    case 'truncated':
      return m.boardingPass.errors.truncated;
    case 'tooLong':
      return m.boardingPass.errors.tooLong;
    case 'invalid':
      return m.boardingPass.errors.invalid(m.boardingPass.errors.invalidFields[error.field]);
  }
}

/** Decodes in the browser only: the PNR and the passenger name never reach the server. */
function readBoardingPass(value: string, locale: Locale, m: Messages): BcbpOutcome {
  const result = parseBcbp(value);
  if (!result.ok) return { error: errorMessage(result.error, m) };
  const { pass } = result;
  // parseBcbp already rejects a designator or number the add form would refuse; no raw fallback.
  const flightNumber = parseFlightNumber(`${pass.carrier}${pass.flightNumber}`);
  if (!flightNumber) return { error: errorMessage({ code: 'invalid', field: 'flightNumber' }, m) };
  const notes = [
    m.boardingPass.imported(
      flightNumber,
      `${pass.from} → ${pass.to}`,
      formatLocalDateHeading(pass.date, locale),
      pass.seat,
    ),
    pass.legCount > 1 ? m.boardingPass.multiLegNote(pass.legCount) : '',
  ].filter(Boolean);
  return {
    prefill: {
      flightNumber,
      date: pass.date,
      origin: pass.from,
      destination: pass.to,
      detail: notes.join(' · '),
    },
  };
}

export function BoardingPassScreen({ onParsed }: BoardingPassScreenProps) {
  const { locale, m } = useLocale();
  const [support] = useState(() => scanSupport());
  const [scan, setScan] = useState<ScanState>('idle');
  const [raw, setRaw] = useState('');
  const [error, setError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const onParsedRef = useRef(onParsed);
  onParsedRef.current = onParsed;

  const failed = typeof scan === 'object' ? scan.failed : null;
  const scanHint =
    failed === 'denied'
      ? m.boardingPass.scanDenied
      : failed === 'unavailable'
        ? m.boardingPass.scanUnavailable
        : support === 'unsupported'
          ? m.boardingPass.scanUnsupported
          : m.boardingPass.scanHint;

  useEffect(() => {
    if (scan !== 'scanning') return;
    const video = videoRef.current;
    const Detector = barcodeDetectorConstructor();
    if (!video || !Detector) {
      setScan('idle');
      return;
    }
    const stop = (stream: MediaStream | null): void => {
      for (const track of stream?.getTracks() ?? []) track.stop();
    };
    let cancelled = false;
    let stream: MediaStream | null = null;
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (cancelled) {
          stop(stream);
          return;
        }
        video.muted = true;
        video.srcObject = stream;
        await video.play();
        const detector = new Detector({ formats: [...BOARDING_PASS_FORMATS] });
        const value = await waitForBarcode(detector, video, () => cancelled);
        if (!value || cancelled) return;
        const outcome = readBoardingPass(value, getActiveLocale(), getActiveMessages());
        if ('error' in outcome) {
          setError(outcome.error);
          setScan('idle');
          return;
        }
        // Stop the camera now rather than relying on the parent unmounting this screen.
        setScan('idle');
        onParsedRef.current(outcome.prefill);
      } catch (err) {
        if (!cancelled) setScan({ failed: cameraFailure(err) });
      }
    })();
    return () => {
      cancelled = true;
      stop(stream);
      if (video.srcObject) video.srcObject = null;
    };
  }, [scan]);

  function handleSubmit(e: Event): void {
    e.preventDefault();
    const outcome = readBoardingPass(raw, locale, m);
    if ('error' in outcome) setError(outcome.error);
    else onParsed(outcome.prefill);
  }

  return (
    <div class="stack">
      <header class="screen-header">
        <a href={routeHref('flights-new')} class="back-link" aria-label={m.boardingPass.backLabel}>
          <BackIcon />
        </a>
        <h1 class="screen-title screen-title--grow">{m.boardingPass.title}</h1>
      </header>

      <section class="sheet">
        {support === 'ready' &&
          (scan === 'scanning' ? (
            <>
              <video ref={videoRef} class="scan-video" playsinline muted aria-label={m.boardingPass.scanHint} />
              <button type="button" class="btn btn--secondary" onClick={() => setScan('idle')}>
                {m.boardingPass.scanStop}
              </button>
            </>
          ) : (
            <button
              type="button"
              class="btn btn--secondary"
              onClick={() => {
                setError(null);
                setScan('scanning');
              }}
            >
              <ScanIcon />
              <span>{m.boardingPass.scanButton}</span>
            </button>
          ))}
        <p class="field-hint" aria-live="polite">
          {scanHint}
        </p>
      </section>

      <form class="sheet" onSubmit={handleSubmit} noValidate>
        <div class="field">
          <label class="field-label" for="bcbp-text">
            {m.boardingPass.manualLabel}
          </label>
          <textarea
            id="bcbp-text"
            name="bcbp"
            class="field-input mono bcbp-input"
            rows={4}
            maxLength={BCBP_MAX_LENGTH}
            value={raw}
            placeholder={m.boardingPass.manualPlaceholder}
            autoCapitalize="characters"
            autoComplete="off"
            autoCorrect="off"
            spellcheck={false}
            aria-invalid={error ? 'true' : undefined}
            aria-describedby={error ? 'bcbp-text-hint bcbp-text-error' : 'bcbp-text-hint'}
            onInput={(e) => {
              setRaw((e.currentTarget as HTMLTextAreaElement).value);
              if (error) setError(null);
            }}
          />
          <p id="bcbp-text-hint" class="field-hint">
            {m.boardingPass.manualHint}
          </p>
          {error && (
            <p id="bcbp-text-error" class="field-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <button type="submit" class="btn btn--primary" disabled={raw.trim().length === 0}>
          {m.boardingPass.submitButton}
        </button>
      </form>
    </div>
  );
}
