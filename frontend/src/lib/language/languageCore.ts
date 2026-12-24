/** On-device transcription and translation: the pure decisions (unit-tested). */
import { LOCALES, LOCALE_INFO, languageOf, type Locale } from '@/i18n/locales';

/* ---------------- voice-note transcription ---------------- */

/** Recognizer language for an app language: "hi" → "hi-IN". */
export const speechTagFor = (l: Locale) => LOCALE_INFO[l].tag;

export type PackState = 'installed' | 'pending' | 'downloadable' | 'unknown';
export interface SpeechChoice { tag: string; locale: Locale; state: PackState }

const hasLang = (list: readonly string[] | undefined, tag: string) => !!list?.some((x) => languageOf(x) === languageOf(tag));

/** "Transcribe in…": the app's languages, app language first then English and Hindi, each with its pack state.
 *  Languages the recognizer says it can't do on this phone are left out. */
export function transcribeChoices(appLocale: Locale, status: { installed?: string[]; pending?: string[]; supported?: string[]; unknown?: boolean }): SpeechChoice[] {
  const order = [appLocale, 'en', 'hi', ...LOCALES].filter((l, i, a) => a.indexOf(l) === i) as Locale[];
  const known = !status.unknown && (status.installed || status.supported);
  const out: SpeechChoice[] = [];
  for (const l of order) {
    const tag = speechTagFor(l);
    const state: PackState = !known ? 'unknown'
      : hasLang(status.installed, tag) ? 'installed'
        : hasLang(status.pending, tag) ? 'pending'
          : hasLang(status.supported, tag) ? 'downloadable' : 'unknown';
    if (known && state === 'unknown') continue;
    out.push({ tag, locale: l, state });
  }
  return out;
}

export type SpeechProblem = 'needPack' | 'unsupported' | 'tooOld' | 'noOnDevice' | 'permission' | 'busy' | 'noFile' | 'failed';

/** What a failed transcription means for the person (and which fix to offer). */
export function speechProblem(code: string): SpeechProblem {
  switch (code) {
    case 'ERR_LANGUAGE_UNAVAILABLE': return 'needPack';
    case 'ERR_LANGUAGE_NOT_SUPPORTED': return 'unsupported';
    case 'ERR_UNSUPPORTED_ANDROID': return 'tooOld';
    case 'ERR_NO_ON_DEVICE': return 'noOnDevice';
    case 'ERR_PERMISSION': return 'permission';
    case 'ERR_BUSY': return 'busy';
    case 'ERR_NO_FILE': case 'ERR_DECODE': return 'noFile';
    default: return 'failed';
  }
}

/* ---------------- message translation ---------------- */

/** Translate into the app language when the on-device translator has it, else into English. */
export const translationTarget = (appLocale: Locale, available: readonly string[]) => (available.includes(appLocale) ? appLocale : 'en');

/** Worth offering "Translate": has letters (not only emoji, numbers, links). */
export function isTranslatable(text: string | undefined): boolean {
  if (!text) return false;
  const plain = text.replace(/https?:\/\/\S+/g, '').replace(/[\p{N}\p{P}\p{S}\p{Z}\p{Extended_Pictographic}\s]/gu, '');
  return plain.length >= 2;
}

export type TranslationPlan =
  | { kind: 'unknown' }
  | { kind: 'romanized'; from: string }
  | { kind: 'same'; from: string }
  | { kind: 'unsupported'; from: string }
  | { kind: 'download'; from: string; to: string; missing: string[] }
  | { kind: 'ready'; from: string; to: string };

/** From the identified language (ML Kit tag, "und" when unsure) to what happens next. English needs no download. */
export function planTranslation(detected: string, to: string, available: readonly string[], downloaded: readonly string[]): TranslationPlan {
  if (!detected || detected === 'und') return { kind: 'unknown' };
  const from = languageOf(detected);
  // Hindi typed in English letters ("hi-Latn"): the on-device models only read the native script
  if (/-latn$/i.test(detected) && from !== 'en') return { kind: 'romanized', from };
  if (from === to) return { kind: 'same', from };
  if (!available.includes(from)) return { kind: 'unsupported', from };
  const missing = [from, to].filter((l) => l !== 'en' && !downloaded.includes(l));
  return missing.length ? { kind: 'download', from, to, missing } : { kind: 'ready', from, to };
}

/** Approximate download size of one language model (ML Kit's own figure). */
export const MODEL_MB = 30;

/* ---------------- Settings › Chats ---------------- */

export interface LanguagePrefs {
  /** "Transcribe" on voice notes (on-device recognizer) */
  voiceTranscripts: boolean;
}

export const DEFAULT_LANGUAGE_PREFS: LanguagePrefs = { voiceTranscripts: true };

export function parseLanguagePrefs(raw: string | null | undefined): LanguagePrefs {
  try {
    const o = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    const bool = (k: keyof LanguagePrefs) => (typeof o?.[k] === 'boolean' ? (o[k] as boolean) : DEFAULT_LANGUAGE_PREFS[k]);
    return { voiceTranscripts: bool('voiceTranscripts') };
  } catch {
    return DEFAULT_LANGUAGE_PREFS;
  }
}
