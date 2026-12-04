import { useState } from 'preact/hooks';
import { SplitFlap } from '../components/SplitFlap.tsx';
import { useLocale } from '../locale.ts';

export interface AuthScreenProps {
  initialized: boolean;
  busy: boolean;
  error: string | null;
  onRegister: (token: string, displayName: string) => Promise<void>;
  onLogin: () => Promise<void>;
}

export function AuthScreen({ initialized, busy, error, onRegister, onLogin }: AuthScreenProps) {
  const { m } = useLocale();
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
            {m.app.name}
          </h1>
          <SplitFlap value={m.auth.flapCode} length={m.auth.flapCode.length} size="sm" label={m.auth.loginTitle} />
        </div>
        <p class="body-muted">{m.app.tagline}</p>
      </header>

      {error && (
        <p class="notice-error" role="alert">
          {error}
        </p>
      )}

      {!initialized ? (
        <form class="sheet" onSubmit={handleSubmit}>
          <h2 class="sheet-title">{m.auth.setupTitle}</h2>
          <p class="body-muted">
            {m.auth.setupHintPrefix}
            <code class="code-chip" translate={false}>
              {m.auth.setupHintCmd}
            </code>
            {m.auth.setupHintSuffix}
          </p>
          <label class="field">
            <span class="field-label">{m.auth.tokenLabel}</span>
            <input
              class="field-input mono"
              name="setup-token"
              type="text"
              value={token}
              placeholder={m.auth.tokenPlaceholder}
              onInput={(e) => setToken((e.currentTarget as HTMLInputElement).value)}
              autocomplete="off"
              spellcheck={false}
              required
            />
          </label>
          <label class="field">
            <span class="field-label">{m.auth.displayNameLabel}</span>
            <input
              class="field-input"
              name="display-name"
              type="text"
              value={displayName}
              placeholder={m.auth.displayNamePlaceholder}
              onInput={(e) => setDisplayName((e.currentTarget as HTMLInputElement).value)}
              autocomplete="name"
            />
          </label>
          <button type="submit" class="btn btn--primary" disabled={busy || !token.trim()}>
            {busy ? m.auth.registerBusy : m.auth.registerSubmit}
          </button>
        </form>
      ) : (
        <section class="sheet" aria-label={m.auth.loginTitle}>
          <h2 class="sheet-title">{m.auth.loginTitle}</h2>
          <p class="body-muted">{m.auth.loginHint}</p>
          <button type="button" class="btn btn--primary" disabled={busy} onClick={onLogin}>
            {busy ? m.auth.loginBusy : m.auth.loginSubmit}
          </button>
        </section>
      )}
    </main>
  );
}
