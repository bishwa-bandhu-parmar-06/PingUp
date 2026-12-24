import type { Locale } from './locales';

export type PluralCategory = 'one' | 'other';

/** CLDR cardinal rules for the app's languages (Hermes may lack Intl.PluralRules). All of them only use one/other. */
export function pluralCategory(locale: Locale, n: number): PluralCategory {
  const abs = Math.abs(n);
  const i = Math.floor(abs);
  switch (locale) {
    // one: i = 0 or n = 1 (0 and 1 take the singular)
    case 'hi': case 'bn': case 'gu': case 'kn':
      return i === 0 || abs === 1 ? 'one' : 'other';
    // one: n = 0..1 (integers 0 and 1)
    case 'pa':
      return abs === 0 || abs === 1 ? 'one' : 'other';
    // one: n = 1 (mr, te, ta, ml); en: i = 1 with no visible fraction
    default:
      return abs === 1 ? 'one' : 'other';
  }
}
