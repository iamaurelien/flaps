import { useEffect, useState } from 'preact/hooks';
import { getMessages, type Locale, type LocalePreference, type Messages, resolveLocale } from '../shared/i18n/index.ts';

const STORAGE_KEY = 'flaps:locale';
const listeners = new Set<() => void>();
const notify = () => {
  for (const fn of listeners) fn();
};
const browserLanguages = (): readonly string[] =>
  typeof navigator === 'undefined'
    ? []
    : navigator.languages?.length
      ? navigator.languages
      : navigator.language
        ? [navigator.language]
        : [];

export function getStoredLocale(): LocalePreference {
  if (typeof window === 'undefined') return 'auto';
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === 'fr' || raw === 'es' || raw === 'auto') return raw;
  } catch {}
  return 'auto';
}

export const getActiveLocale = (): Locale => resolveLocale(getStoredLocale(), browserLanguages());
export const getActiveMessages = (): Messages => getMessages(getActiveLocale());

export function applyLocale(pref: LocalePreference): Locale {
  const effective = resolveLocale(pref, browserLanguages());
  if (typeof document !== 'undefined') {
    document.documentElement.lang = effective;
    document.querySelector('meta[name="description"]')?.setAttribute('content', getMessages(effective).app.description);
  }
  return effective;
}

export function setLocalePreference(pref: LocalePreference): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, pref);
  } catch {}
  applyLocale(pref);
  notify();
}

export function initLocale(): () => void {
  applyLocale(getStoredLocale());
  const onChange = () => {
    if (getStoredLocale() === 'auto') {
      applyLocale('auto');
      notify();
    }
  };
  window.addEventListener('languagechange', onChange);
  return () => window.removeEventListener('languagechange', onChange);
}

export function useLocale(): {
  locale: Locale;
  preference: LocalePreference;
  m: Messages;
  setPreference: (pref: LocalePreference) => void;
} {
  const [preference, setPref] = useState<LocalePreference>(getStoredLocale);
  const [locale, setLoc] = useState<Locale>(getActiveLocale);
  useEffect(() => {
    const sync = () => {
      setPref(getStoredLocale());
      setLoc(getActiveLocale());
    };
    listeners.add(sync);
    return () => {
      listeners.delete(sync);
    };
  }, []);
  return { locale, preference, m: getMessages(locale), setPreference: setLocalePreference };
}
