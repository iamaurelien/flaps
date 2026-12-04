import { es } from './es.ts';
import { fr, type Messages } from './fr.ts';

export { es, fr, type Messages };
export type Locale = 'fr' | 'es';
export type LocalePreference = 'auto' | Locale;
export const LOCALES: readonly Locale[] = ['fr', 'es'];
export const BCP47_BY_LOCALE: Record<Locale, string> = { fr: 'fr-FR', es: 'es-ES' };
export const getMessages = (locale: Locale): Messages => (locale === 'es' ? es : fr);

/** Resolves an explicit preference or navigator language list to a supported locale (defaults to `fr`). */
export function resolveLocale(pref: LocalePreference, languages: readonly string[] = []): Locale {
  if (pref === 'fr' || pref === 'es') return pref;
  for (const raw of languages) {
    const base = raw.trim().toLowerCase().split(/[-_]/)[0];
    if (base === 'es' || base === 'fr') return base;
  }
  return 'fr';
}

const regionCache = new Map<Locale, Intl.DisplayNames | null>();

export function formatRegionName(code: string, locale: Locale): string {
  const upper = code.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(upper)) return upper;
  if (!regionCache.has(locale)) {
    try {
      regionCache.set(locale, new Intl.DisplayNames([BCP47_BY_LOCALE[locale]], { type: 'region' }));
    } catch {
      regionCache.set(locale, null);
    }
  }
  try {
    return regionCache.get(locale)?.of(upper) ?? upper;
  } catch {
    return upper;
  }
}
