import { useEffect, useState } from 'preact/hooks';
import type { MeResponse } from '../../shared/types.ts';
import { useLocale } from '../locale.ts';

type PassportScreenComponent = (props: { me: MeResponse | null }) => preact.JSX.Element;

/**
 * Charge l'écran Passeport à la demande : sa silhouette des continents, son décor et son rendu de partage
 * restent hors du JS initial (le chunk est quand même précaché par le Service Worker, donc disponible hors ligne).
 */
export function PassportRoute({ me }: { me: MeResponse | null }) {
  const { m } = useLocale();
  const [Screen, setScreen] = useState<PassportScreenComponent | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    import('./PassportScreen.tsx')
      .then((mod) => {
        if (!cancelled) setScreen(() => mod.PassportScreen);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (Screen) return <Screen me={me} />;
  if (failed) {
    return (
      <div class="notice-error" role="alert">
        {m.passport.errorLoad}
      </div>
    );
  }
  return (
    <div class="sheet" aria-busy="true" role="status" aria-live="polite">
      <h1 class="sr-only">{m.passport.title}</h1>
      <span class="sr-only">{m.app.loading}</span>
    </div>
  );
}
