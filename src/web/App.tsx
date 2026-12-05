import {
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  startAuthentication,
  startRegistration,
} from '@simplewebauthn/browser';
import { useEffect, useState } from 'preact/hooks';
import type { Flight } from '../shared/flights.ts';
import type { AuthStatus, MeResponse } from '../shared/types.ts';
import { registerServiceWorker, type SwUpdateHandle } from '../sw/register.ts';
import { getJson, postJson } from './api.ts';
import { TabBar } from './components/TabBar.tsx';
import { getActiveMessages, useLocale } from './locale.ts';
import { navigate, useFlightFocusId, useRoute } from './router.ts';
import { type AddFlightPrefill, AddFlightScreen } from './screens/AddFlightScreen.tsx';
import { AuthScreen } from './screens/AuthScreen.tsx';
import { BoardingPassScreen } from './screens/BoardingPassScreen.tsx';
import { type AddedFlightNotice, FlightsScreen } from './screens/FlightsScreen.tsx';
import { GlobeScreen } from './screens/GlobeScreen.tsx';
import { PassportRoute } from './screens/PassportRoute.tsx';
import { SettingsScreen } from './screens/SettingsScreen.tsx';
import { getStoredTheme, setThemePreference, type ThemePreference } from './theme.ts';

export function App() {
  const { m } = useLocale();
  const route = useRoute();
  const focusedFlightId = useFlightFocusId();
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [me, setMe] = useState<MeResponse | null>(null);
  const [theme, setTheme] = useState<ThemePreference>(() => getStoredTheme());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [swUpdate, setSwUpdate] = useState<SwUpdateHandle | null>(null);
  const [addedNotice, setAddedNotice] = useState<AddedFlightNotice | null>(null);
  const [prefill, setPrefill] = useState<AddFlightPrefill | null>(null);

  useEffect(() => {
    registerServiceWorker((handle) => setSwUpdate(handle));
  }, []);

  // A boarding-pass prefill is a one-shot hand-off: it is dropped as soon as the add screen is left.
  useEffect(() => {
    if (route !== 'flights-new') setPrefill(null);
  }, [route]);

  async function refresh(): Promise<void> {
    setError(null);
    const next = await getJson<AuthStatus>('/api/auth/status');
    setStatus(next);
    if (next.authenticated) {
      const meData = await getJson<MeResponse>('/api/me').catch(() => null);
      setMe(meData);
    } else {
      setMe(null);
    }
  }

  useEffect(() => {
    refresh().catch(() => setError(getActiveMessages().auth.errorLoad));
  }, []);

  useEffect(() => {
    const map = {
      flights: m.flights.title,
      'flights-new': m.addFlight.title,
      'flights-bcbp': m.boardingPass.title,
      globe: m.globe.title,
      passport: m.passport.title,
      settings: m.settings.title,
    };
    const title = !status
      ? ''
      : !status.authenticated || !me
        ? status.initialized
          ? m.auth.loginTitle
          : m.auth.setupTitle
        : map[route];
    document.title = title ? m.app.pageTitle(title) : m.app.name;
  }, [status, me, route, m]);

  async function handleRegister(token: string, displayName: string): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const { challengeId, options } = await postJson<{
        challengeId: string;
        options: PublicKeyCredentialCreationOptionsJSON;
      }>('/api/auth/register/options', { token, displayName: displayName || undefined });
      const response = await startRegistration({ optionsJSON: options });
      await postJson('/api/auth/register/verify', { challengeId, response });
      await refresh();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : m.auth.errorRegister);
    } finally {
      setBusy(false);
    }
  }

  async function handleLogin(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const { challengeId, options } = await postJson<{
        challengeId: string;
        options: PublicKeyCredentialRequestOptionsJSON;
      }>('/api/auth/login/options', {});
      const response = await startAuthentication({ optionsJSON: options });
      await postJson('/api/auth/login/verify', { challengeId, response });
      await refresh();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : m.auth.errorLogin);
    } finally {
      setBusy(false);
    }
  }

  async function handleLogout(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await postJson('/api/auth/logout', {});
      await refresh();
    } catch {
      setError(m.auth.errorLogout);
    } finally {
      setBusy(false);
    }
  }

  function handleThemeChange(pref: ThemePreference): void {
    setTheme(pref);
    setThemePreference(pref);
  }

  function handleFlightAdded(flight: Flight): void {
    setAddedNotice({ id: flight.id, flightNumber: flight.flightNumber });
    navigate('flights');
  }

  function handleBoardingPassParsed(next: AddFlightPrefill): void {
    setPrefill(next);
    navigate('flights-new');
  }

  if (!status) {
    return (
      <main id="main-content" class="app-shell" aria-busy="true">
        <div class="sheet" role="status" aria-live="polite">
          <div class="skeleton-block skeleton-block--short" />
          <div class="skeleton-block skeleton-block--wide" />
          <span class="sr-only">{m.app.loading}</span>
        </div>
        {error && (
          <p class="notice-error" role="alert">
            {error}
          </p>
        )}
      </main>
    );
  }

  if (!status.authenticated || !me) {
    return (
      <AuthScreen
        initialized={status.initialized}
        busy={busy}
        error={error}
        onRegister={handleRegister}
        onLogin={handleLogin}
      />
    );
  }

  return (
    <>
      <button type="button" class="skip-link" onClick={() => document.getElementById('main-content')?.focus()}>
        {m.app.skipToContent}
      </button>
      <main id="main-content" class={route === 'globe' ? 'app-shell app-shell--bleed' : 'app-shell'} tabIndex={-1}>
        {swUpdate && (
          <div class="update-banner" role="status" aria-live="polite">
            <span class="update-banner-text">{m.app.updateAvailable}</span>
            <button type="button" class="btn btn--primary update-banner-btn" onClick={() => swUpdate.applyUpdate()}>
              {m.app.updateAction}
            </button>
          </div>
        )}
        {error && (
          <p class="notice-error" role="alert">
            {error}
          </p>
        )}
        <div key={route} class={route === 'globe' ? 'screen-view screen-view--bleed' : 'screen-view'}>
          {route === 'flights' && (
            <FlightsScreen
              addedNotice={addedNotice}
              focusedFlightId={focusedFlightId}
              onClearNotice={() => setAddedNotice(null)}
            />
          )}
          {route === 'flights-new' && <AddFlightScreen prefill={prefill} onFlightAdded={handleFlightAdded} />}
          {route === 'flights-bcbp' && <BoardingPassScreen onParsed={handleBoardingPassParsed} />}
          {route === 'globe' && <GlobeScreen />}
          {route === 'passport' && <PassportRoute me={me} />}
          {route === 'settings' && (
            <SettingsScreen
              me={me}
              theme={theme}
              busy={busy}
              onThemeChange={handleThemeChange}
              onLogout={handleLogout}
            />
          )}
        </div>
      </main>
      <TabBar current={route} />
    </>
  );
}
