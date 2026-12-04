import { useEffect, useRef, useState } from 'preact/hooks';
import { BCBP_MAX_LENGTH, type BcbpError, parseBcbp } from '../../shared/bcbp.ts';
import { fr } from '../../shared/i18n/fr.ts';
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
import { routeHref } from '../router.ts';
import type { AddFlightPrefill } from './AddFlightScreen.tsx';

export interface BoardingPassScreenProps {
  onParsed: (prefill: AddFlightPrefill) => void;
}

type ScanState = 'idle' | 'scanning' | { failed: CameraFailure };
type BcbpOutcome = { prefill: AddFlightPrefill } | { error: string };

function errorMessage(error: BcbpError): string {
  switch (error.code) {
    case 'empty':
      return fr.boardingPass.errors.empty;
    case 'format':
      return fr.boardingPass.errors.format;
    case 'truncated':
      return fr.boardingPass.errors.truncated;
    case 'tooLong':
      return fr.boardingPass.errors.tooLong;
    case 'invalid':
      return fr.boardingPass.errors.invalid(fr.boardingPass.errors.invalidFields[error.field]);
  }
}

/** Decodes in the browser only: the PNR and the passenger name never reach the server. */
function readBoardingPass(value: string): BcbpOutcome {
  const result = parseBcbp(value);
  if (!result.ok) return { error: errorMessage(result.error) };
  const { pass } = result;
  // parseBcbp already rejects a designator or number the add form would refuse; no raw fallback.
  const flightNumber = parseFlightNumber(`${pass.carrier}${pass.flightNumber}`);
  if (!flightNumber) return { error: errorMessage({ code: 'invalid', field: 'flightNumber' }) };
  const notes = [
    fr.boardingPass.imported(flightNumber, `${pass.from} → ${pass.to}`, formatLocalDateHeading(pass.date), pass.seat),
    pass.legCount > 1 ? fr.boardingPass.multiLegNote(pass.legCount) : '',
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
      ? fr.boardingPass.scanDenied
      : failed === 'unavailable'
        ? fr.boardingPass.scanUnavailable
        : support === 'unsupported'
          ? fr.boardingPass.scanUnsupported
          : fr.boardingPass.scanHint;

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
        const outcome = readBoardingPass(value);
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
    const outcome = readBoardingPass(raw);
    if ('error' in outcome) setError(outcome.error);
    else onParsed(outcome.prefill);
  }

  return (
    <div class="stack">
      <header class="screen-header">
        <a href={routeHref('flights-new')} class="back-link" aria-label={fr.boardingPass.backLabel}>
          <BackIcon />
        </a>
        <h1 class="screen-title screen-title--grow">{fr.boardingPass.title}</h1>
      </header>

      <section class="sheet">
        {support === 'ready' &&
          (scan === 'scanning' ? (
            <>
              <video ref={videoRef} class="scan-video" playsinline muted aria-label={fr.boardingPass.scanHint} />
              <button type="button" class="btn btn--secondary" onClick={() => setScan('idle')}>
                {fr.boardingPass.scanStop}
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
              <span>{fr.boardingPass.scanButton}</span>
            </button>
          ))}
        <p class="field-hint" aria-live="polite">
          {scanHint}
        </p>
      </section>

      <form class="sheet" onSubmit={handleSubmit} noValidate>
        <div class="field">
          <label class="field-label" for="bcbp-text">
            {fr.boardingPass.manualLabel}
          </label>
          <textarea
            id="bcbp-text"
            name="bcbp"
            class="field-input mono bcbp-input"
            rows={4}
            maxLength={BCBP_MAX_LENGTH}
            value={raw}
            placeholder={fr.boardingPass.manualPlaceholder}
            autoCapitalize="characters"
            autoComplete="off"
            autoCorrect="off"
            spellcheck={false}
            aria-invalid={error ? 'true' : undefined}
            aria-describedby="bcbp-text-hint"
            onInput={(e) => {
              setRaw((e.currentTarget as HTMLTextAreaElement).value);
              if (error) setError(null);
            }}
          />
          <p id="bcbp-text-hint" class="field-hint">
            {fr.boardingPass.manualHint}
          </p>
          {error && (
            <p class="field-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <button type="submit" class="btn btn--primary" disabled={raw.trim().length === 0}>
          {fr.boardingPass.submitButton}
        </button>
      </form>
    </div>
  );
}
