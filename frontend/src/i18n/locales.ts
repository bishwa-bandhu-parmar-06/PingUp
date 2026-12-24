/** The app's languages. English is the source and the fallback for any missing string. */
export const LOCALES = ['en', 'hi', 'bn', 'mr', 'te', 'ta', 'gu', 'kn', 'ml', 'pa'] as const;
export type Locale = (typeof LOCALES)[number];
export type LanguagePref = 'system' | Locale;

export interface LocaleInfo {
  code: Locale;
  /** the language's own name (shown in the picker whatever the app language) */
  native: string;
  /** English name (search, accessibility) */
  english: string;
  /** BCP 47 tag for Intl and Android (India region) */
  tag: string;
}

export const LOCALE_INFO: Record<Locale, LocaleInfo> = {
  en: { code: 'en', native: 'English', english: 'English', tag: 'en-IN' },
  hi: { code: 'hi', native: 'हिन्दी', english: 'Hindi', tag: 'hi-IN' },
  bn: { code: 'bn', native: 'বাংলা', english: 'Bengali', tag: 'bn-IN' },
  mr: { code: 'mr', native: 'मराठी', english: 'Marathi', tag: 'mr-IN' },
  te: { code: 'te', native: 'తెలుగు', english: 'Telugu', tag: 'te-IN' },
  ta: { code: 'ta', native: 'தமிழ்', english: 'Tamil', tag: 'ta-IN' },
  gu: { code: 'gu', native: 'ગુજરાતી', english: 'Gujarati', tag: 'gu-IN' },
  kn: { code: 'kn', native: 'ಕನ್ನಡ', english: 'Kannada', tag: 'kn-IN' },
  ml: { code: 'ml', native: 'മലയാളം', english: 'Malayalam', tag: 'ml-IN' },
  pa: { code: 'pa', native: 'ਪੰਜਾਬੀ', english: 'Punjabi', tag: 'pa-IN' },
};

export const isLocale = (v: unknown): v is Locale => typeof v === 'string' && (LOCALES as readonly string[]).includes(v);

/** Language part of a BCP 47 tag: "hi-IN" → "hi", "pa-Guru-IN" → "pa" (Android's old "in"/"iw" codes don't matter here). */
export const languageOf = (tag: string) => tag.trim().toLowerCase().split(/[-_]/)[0] ?? '';

/** First of the phone's languages the app has, else English. */
export function matchLocale(tags: readonly string[]): Locale {
  for (const t of tags) {
    const l = languageOf(t);
    if (isLocale(l)) return l;
  }
  return 'en';
}

/** The language to show for a saved choice and the phone's languages. */
export const resolveLocale = (pref: LanguagePref, systemTags: readonly string[]): Locale => (pref === 'system' ? matchLocale(systemTags) : pref);

export const parsePref = (v: unknown): LanguagePref => (v === 'system' || isLocale(v) ? v : 'system');
