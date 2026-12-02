import { useState } from 'preact/hooks';
import { fr } from '../../shared/i18n/fr.ts';
import { SplitFlap } from '../components/SplitFlap.tsx';

export interface AuthScreenProps {
  initialized: boolean;
  busy: boolean;
  error: string | null;
  onRegister: (token: string, displayName: string) => Promise<void>;
  onLogin: () => Promise<void>;
}

export function AuthScreen({ initialized, busy, error, onRegister, onLogin }: AuthScreenProps) {
  const [token, setToken] = useState('');
  const [displayName, setDisplayName] = useState('');

  async function handleSubmit(e: Event): Promise<void> {
    e.preventDefault();
    await onRegister(token, displayName);
    setToken('');
  }

  return (
    <main id="main-content" class="app-shell app-shell--auth">
      <header class="auth-brand">
        <div class="auth-brand-row">
          <h1 class="auth-wordmark" translate={false}>
            {fr.app.name}
          </h1>
          <SplitFlap value={fr.auth.flapCode} length={5} size="sm" label={fr.auth.loginTitle} />
        </div>
        <p class="body-muted">{fr.app.tagline}</p>
      </header>

      {error && (
        <p class="notice-error" role="alert">
          {error}
        </p>
      )}

      {!initialized ? (
        <form class="sheet" onSubmit={handleSubmit}>
          <h2 class="sheet-title">{fr.auth.setupTitle}</h2>
          <p class="body-muted">
            {fr.auth.setupHintPrefix}
            <code class="code-chip" translate={false}>
              {fr.auth.setupHintCmd}
            </code>
            {fr.auth.setupHintSuffix}
          </p>
          <label class="field">
            <span class="field-label">{fr.auth.tokenLabel}</span>
            <input
              class="field-input mono"
              name="setup-token"
              type="text"
              value={token}
              placeholder={fr.auth.tokenPlaceholder}
              onInput={(e) => setToken((e.currentTarget as HTMLInputElement).value)}
              autocomplete="off"
              spellcheck={false}
              required
            />
          </label>
          <label class="field">
            <span class="field-label">{fr.auth.displayNameLabel}</span>
            <input
              class="field-input"
              name="display-name"
              type="text"
              value={displayName}
              placeholder={fr.auth.displayNamePlaceholder}
              onInput={(e) => setDisplayName((e.currentTarget as HTMLInputElement).value)}
              autocomplete="name"
            />
          </label>
          <button type="submit" class="btn btn--primary" disabled={busy || !token.trim()}>
            {busy ? fr.auth.registerBusy : fr.auth.registerSubmit}
          </button>
        </form>
      ) : (
        <section class="sheet" aria-label={fr.auth.loginTitle}>
          <h2 class="sheet-title">{fr.auth.loginTitle}</h2>
          <p class="body-muted">{fr.auth.loginHint}</p>
          <button type="button" class="btn btn--primary" disabled={busy} onClick={onLogin}>
            {busy ? fr.auth.loginBusy : fr.auth.loginSubmit}
          </button>
        </section>
      )}
    </main>
  );
}
