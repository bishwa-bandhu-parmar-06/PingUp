/** App strings and formatting. Call t() at render time (never in module-level constants) so a language change shows. */
import { useSyncExternalStore } from 'react';
import { getLocale, localeVersion, subscribeLocale } from './core';

export { t, translate, getLocale, setLocale, localeVersion, subscribeLocale, intlTag, interpolate, type TKey, type TParams } from './core';
export { LOCALES, LOCALE_INFO, isLocale, matchLocale, resolveLocale, parsePref, type Locale, type LanguagePref } from './locales';
export { fmtDate, clockTime, longDate, mediumDate, shortDateTime, weekdayLong, compareText, formatNumber } from './format';

/** Re-renders a component when the app language changes (for UI outside the re-created screens). */
export function useLocale() {
  useSyncExternalStore(subscribeLocale, localeVersion);
  return getLocale();
}
