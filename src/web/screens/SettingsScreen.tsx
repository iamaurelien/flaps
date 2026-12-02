import { fr } from '../../shared/i18n/fr.ts';
import type { MeResponse } from '../../shared/types.ts';
import { SplitFlap } from '../components/SplitFlap.tsx';
import type { ThemePreference } from '../theme.ts';

declare const __APP_VERSION__: string;

export interface SettingsScreenProps {
  me: MeResponse;
  theme: ThemePreference;
  busy: boolean;
  onThemeChange: (pref: ThemePreference) => void;
  onLogout: () => Promise<void>;
}

const THEME_OPTIONS: readonly { value: ThemePreference; label: string }[] = [
  { value: 'system', label: fr.settings.themeSystem },
  { value: 'dark', label: fr.settings.themeDark },
  { value: 'light', label: fr.settings.themeLight },
];

export function SettingsScreen({ me, theme, busy, onThemeChange, onLogout }: SettingsScreenProps) {
  return (
    <div class="stack">
      <header class="screen-header">
        <h1 class="screen-title">{fr.settings.title}</h1>
        <SplitFlap value={fr.settings.flapCode} length={8} size="sm" label={fr.settings.title} />
      </header>

      <section class="stack--tight" aria-label={fr.settings.accountSection}>
        <h2 class="section-heading">{fr.settings.accountSection}</h2>
        <div class="sheet sheet--flush">
          <ul class="kv-list">
            <li class="kv-row">
              <span class="kv-label">{fr.settings.userLabel}</span>
              <span class="kv-value">{me.user.displayName}</span>
            </li>
            <li class="kv-row">
              <span class="kv-label">{fr.settings.providerLabel}</span>
              <span class="kv-value mono" translate={false}>
                {me.provider}
              </span>
            </li>
          </ul>
        </div>
      </section>

      <section class="stack--tight" aria-label={fr.settings.appearanceSection}>
        <h2 class="section-heading">{fr.settings.appearanceSection}</h2>
        <fieldset class="segmented">
          <legend class="sr-only">{fr.settings.themeGroupLabel}</legend>
          {THEME_OPTIONS.map((opt) => (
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

      <section class="stack--tight" aria-label={fr.settings.aboutSection}>
        <h2 class="section-heading">{fr.settings.aboutSection}</h2>
        <div class="sheet sheet--flush">
          <ul class="kv-list">
            <li class="kv-row">
              <span class="kv-label">{fr.settings.versionLabel}</span>
              <span class="kv-value mono" translate={false}>
                v{__APP_VERSION__}
              </span>
            </li>
          </ul>
        </div>
      </section>

      <section class="stack--tight" aria-label={fr.settings.creditsSection}>
        <h2 class="section-heading">{fr.settings.creditsSection}</h2>
        <div class="sheet sheet--flush">
          <ul class="kv-list">
            {fr.settings.credits.map((credit) => (
              <li key={credit.name} class="kv-row">
                <span class="kv-label">{credit.name}</span>
                <span class="kv-value mono">{credit.license}</span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <button type="button" class="btn btn--secondary" disabled={busy} onClick={onLogout}>
        {busy ? fr.settings.logoutBusy : fr.settings.logoutButton}
      </button>
    </div>
  );
}
