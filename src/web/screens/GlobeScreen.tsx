import { useEffect, useRef, useState } from 'preact/hooks';
import { fr } from '../../shared/i18n/fr.ts';
import { SplitFlap } from '../components/SplitFlap.tsx';
import type { GlobeController } from '../globe/map.ts';
import { hasWebGLSupport } from '../globe/support.ts';

type GlobeStatus = 'loading' | 'ready' | 'no-webgl' | 'error';

export function GlobeScreen() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [webgl] = useState<boolean>(() => {
    const ok = hasWebGLSupport();
    if (!ok) console.warn('[flaps:globe] WebGL unavailable; rendering fallback');
    return ok;
  });
  const [status, setStatus] = useState<GlobeStatus>(() => (webgl ? 'loading' : 'no-webgl'));
  const [offline, setOffline] = useState<boolean>(() => navigator.onLine === false);
  const [contextLost, setContextLost] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const container = containerRef.current;
    if (!webgl || !container) return;
    let cancelled = false;
    let controller: GlobeController | null = null;
    setStatus('loading');
    setContextLost(false);

    void import('../globe/map.ts')
      .then(({ mountGlobe }) => {
        if (cancelled) return;
        controller = mountGlobe(container, {
          onReady: () => !cancelled && setStatus('ready'),
          onBasemapUnavailable: (u) => !cancelled && setOffline(u),
          onContextLost: (lost) => !cancelled && setContextLost(lost),
          onNeedsRecreate: () => !cancelled && setAttempt((n) => n + 1),
        });
      })
      .catch(() => !cancelled && setStatus('error'));

    return () => {
      cancelled = true;
      controller?.destroy();
    };
  }, [webgl, attempt]);

  return (
    <section
      class="globe-stage"
      aria-label={fr.globe.mapLabel}
      data-webgl={webgl ? '1' : '0'}
      data-globe-status={status}
    >
      {webgl && <div ref={containerRef} class="globe-canvas" />}
      <header class="globe-header">
        <div class="globe-header-bar">
          <h1 class="globe-title">{fr.globe.title}</h1>
          <SplitFlap value={fr.globe.flapCode} length={fr.globe.flapCode.length} size="sm" label={fr.globe.title} />
        </div>
      </header>
      {webgl && offline && (
        <div class="globe-banner" role="status" aria-live="polite">
          <span class="status-dot globe-banner-dot" aria-hidden="true" />
          <span>{fr.globe.offlineBanner}</span>
        </div>
      )}
      {status === 'loading' && (
        <div class="globe-status-pill" role="status" aria-live="polite">
          {fr.globe.loading}
        </div>
      )}
      {contextLost && (
        <div class="globe-overlay" role="status" aria-live="polite">
          <div class="sheet globe-card">
            <p class="sheet-title">{fr.globe.contextLost}</p>
          </div>
        </div>
      )}
      {status === 'no-webgl' && (
        <div class="globe-overlay">
          <section class="sheet globe-card" aria-label={fr.globe.noWebglTitle}>
            <h2 class="sheet-title">{fr.globe.noWebglTitle}</h2>
            <p class="body-muted">{fr.globe.noWebglBody}</p>
            <a class="btn btn--primary" href="#/flights">
              {fr.globe.openFlightsCta}
            </a>
          </section>
        </div>
      )}
      {status === 'error' && (
        <div class="globe-overlay">
          <div class="sheet globe-card" role="alert">
            <h2 class="sheet-title">{fr.globe.loadErrorTitle}</h2>
            <p class="body-muted">{fr.globe.loadErrorBody}</p>
            <button type="button" class="btn btn--primary" onClick={() => setAttempt((n) => n + 1)}>
              {fr.globe.retry}
            </button>
          </div>
        </div>
      )}
      {webgl && (
        <aside class="globe-credit" aria-label={fr.globe.creditAriaLabel}>
          <span>{fr.globe.creditPrefix}</span>{' '}
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">
            {fr.globe.creditLinkLabel}
          </a>
        </aside>
      )}
    </section>
  );
}
