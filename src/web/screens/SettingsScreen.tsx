import { useEffect, useState } from 'preact/hooks';
import type { LocalePreference, Messages } from '../../shared/i18n/index.ts';
import type { MeResponse } from '../../shared/types.ts';
import { SplitFlap } from '../components/SplitFlap.tsx';
import { getActiveLocale, useLocale } from '../locale.ts';
import { type BrowserPushState, disablePush, enablePush, loadPushState, syncPushLocale } from '../push.ts';
import type { ThemePreference } from '../theme.ts';

declare const __APP_VERSION__: string;

export interface SettingsScreenProps {
  me: MeResponse;
  theme: ThemePreference;
  busy: boolean;
  onThemeChange: (pref: ThemePreference) => void;
  onLogout: () => Promise<void>;
}

function pushDisplay(push: BrowserPushState, m: Messages) {
  const t = m.settings.notifications;
  if (push.error) return { tone: 'cancelled', text: t.statusError, hint: t.hintError };
  if (!push.supported) return { tone: 'neutral', text: t.statusUnsupported, hint: t.hintUnsupported };
  if (!push.configured) return { tone: 'neutral', text: t.statusUnconfigured, hint: t.hintUnconfigured };
  if (push.permission === 'denied') return { tone: 'neutral', text: t.statusDenied, hint: t.hintDenied };
  if (push.subscribed) return { tone: 'ontime', text: t.statusActive, hint: t.hintActive };
  return { tone: 'neutral', text: t.statusInactive, hint: null };
}

function NotificationsSection({ m }: { m: Messages }) {
  const [push, setPush] = useState<BrowserPushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const t = m.settings.notifications;

  useEffect(() => {
    let active = true;
    loadPushState().then((next) => active && setPush(next));
    return () => {
      active = false;
    };
  }, []);

  if (!push) return null;
  const { tone, text, hint } = pushDisplay(push, m);
  const canAct = !push.error && push.supported && push.configured && push.permission !== 'denied';
  const label = busy
    ? push.subscribed
      ? t.disablingBusy
      : t.enablingBusy
    : push.subscribed
      ? t.disableButton
      : push.permission === 'granted'
        ? t.subscribeButton
        : t.enableButton;

  async function onToggle(): Promise<void> {
    if (!push) return;
    setBusy(true);
    setErr(null);
    try {
      if (push.subscribed) await disablePush();
      else if (push.publicKey) await enablePush(push.publicKey);
      setPush(await loadPushState());
    } catch {
      setErr(push.subscribed ? t.errorUnsubscribe : t.errorSubscribe);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section class="stack--tight" aria-label={t.section}>
      <h2 class="section-heading">{t.section}</h2>
      <div class="sheet sheet--flush">
        <ul class="kv-list">
          <li class="kv-row">
            <span class="kv-label">{t.statusLabel}</span>
            <span class={`status-pill status-pill--${tone}`} aria-live="polite">
              <span class="status-dot" aria-hidden="true" />
              <span>{text}</span>
            </span>
          </li>
          {push.configured && push.activeSubscriptions > 0 && (
            <li class="kv-row">
              <span class="kv-label">{t.devicesLabel}</span>
              <span class="kv-value mono">{push.activeSubscriptions}</span>
            </li>
          )}
        </ul>
        {(hint || canAct || err) && (
          <div class="settings-push-body">
            {hint && <p class="body-muted">{hint}</p>}
            {err && (
              <p class="notice-error" role="alert">
                {err}
              </p>
            )}
            {canAct && (
              <button
                type="button"
                class={push.subscribed ? 'btn btn--secondary' : 'btn btn--primary'}
                disabled={busy}
                onClick={() => void onToggle()}
              >
                {label}
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

export function SettingsScreen({ me, theme, busy, onThemeChange, onLogout }: SettingsScreenProps) {
  const { preference, m, setPreference } = useLocale();
  const themeOptions: readonly { value: ThemePreference; label: string }[] = [
    { value: 'system', label: m.settings.themeSystem },
    { value: 'dark', label: m.settings.themeDark },
    { value: 'light', label: m.settings.themeLight },
  ];
  const languageOptions: readonly { value: LocalePreference; label: string }[] = [
    { value: 'auto', label: m.settings.languageAuto },
    { value: 'fr', label: m.settings.languageFr },
    { value: 'es', label: m.settings.languageEs },
  ];

  return (
    <div class="stack">
      <header class="screen-header">
        <h1 class="screen-title">{m.settings.title}</h1>
        <SplitFlap value={m.settings.flapCode} length={m.settings.flapCode.length} size="sm" label={m.settings.title} />
      </header>

      <section class="stack--tight" aria-label={m.settings.accountSection}>
        <h2 class="section-heading">{m.settings.accountSection}</h2>
        <div class="sheet sheet--flush">
          <ul class="kv-list">
            <li class="kv-row">
              <span class="kv-label">{m.settings.userLabel}</span>
              <span class="kv-value">{me.user.displayName}</span>
            </li>
            <li class="kv-row">
              <span class="kv-label">{m.settings.providerLabel}</span>
              <span class="kv-value mono" translate={false}>
                {me.provider}
              </span>
            </li>
          </ul>
        </div>
      </section>

      <section class="stack--tight" aria-label={m.settings.appearanceSection}>
        <h2 class="section-heading">{m.settings.appearanceSection}</h2>
        <fieldset class="segmented">
          <legend class="sr-only">{m.settings.themeGroupLabel}</legend>
          {themeOptions.map((opt) => (
            <label key={opt.value} class="segmented-option">
              <input
                type="radio"
                name="theme"
                value={opt.value}
                checked={theme === opt.value}
                class="sr-only"
                onChange={() => onThemeChange(opt.value)}
              />
              <span>{opt.label}</span>
            </label>
          ))}
        </fieldset>
      </section>

      <section class="stack--tight" aria-label={m.settings.languageSection}>
        <h2 class="section-heading">{m.settings.languageSection}</h2>
        <fieldset class="segmented">
          <legend class="sr-only">{m.settings.languageGroupLabel}</legend>
          {languageOptions.map((opt) => (
            <label key={opt.value} class="segmented-option">
              <input
                type="radio"
                name="locale"
                value={opt.value}
                checked={preference === opt.value}
                class="sr-only"
                onChange={() => {
                  setPreference(opt.value);
                  void syncPushLocale(getActiveLocale());
                }}
              />
              <span>{opt.label}</span>
            </label>
          ))}
        </fieldset>
      </section>

      <NotificationsSection m={m} />

      <section class="stack--tight" aria-label={m.settings.aboutSection}>
        <h2 class="section-heading">{m.settings.aboutSection}</h2>
        <div class="sheet sheet--flush">
          <ul class="kv-list">
            <li class="kv-row">
              <span class="kv-label">{m.settings.versionLabel}</span>
              <span class="kv-value mono" translate={false}>
                v{__APP_VERSION__}
              </span>
            </li>
          </ul>
        </div>
      </section>

      <section class="stack--tight" aria-label={m.settings.creditsSection}>
        <h2 class="section-heading">{m.settings.creditsSection}</h2>
        <div class="sheet sheet--flush">
          <ul class="kv-list">
            {m.settings.credits.map((credit) => (
              <li key={credit.name} class="kv-row">
                <span class="kv-label">{credit.name}</span>
                <span class="kv-value mono">{credit.license}</span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <button type="button" class="btn btn--secondary" disabled={busy} onClick={onLogout}>
        {busy ? m.settings.logoutBusy : m.settings.logoutButton}
      </button>
    </div>
  );
}
