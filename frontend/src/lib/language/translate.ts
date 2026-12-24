/** Message translation on this phone (ML Kit). Text never leaves the phone; only the language models are downloaded
 *  from Google, once, after the person agrees. Results are kept for this session only. */
import { useSyncExternalStore } from 'react';
import { getLocale, intlTag, translate as tr } from '@/i18n/core';
import { LOCALE_INFO, type Locale } from '@/i18n/locales';
import { errorCode, languageNative } from './native';
import { planTranslation, translationTarget, type TranslationPlan } from './languageCore';

export type Translation =
  | { state: 'running' }
  | { state: 'done'; text: string; from: string; to: string; showOriginal: boolean }
  | { state: 'error' };

const results = new Map<string, Translation>();
let version = 0;
const subs = new Set<() => void>();
const emit = () => { version += 1; subs.forEach((f) => f()); };
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

export function useTranslation(id: string) {
  useSyncExternalStore(subscribe, () => version);
  return results.get(id);
}

export const canTranslate = () => !!languageNative;

export const translations = {
  get: (id: string) => results.get(id),
  toggleOriginal(id: string) {
    const r = results.get(id);
    if (r?.state !== 'done') return;
    results.set(id, { ...r, showOriginal: !r.showOriginal });
    emit();
  },
  clear(id: string) { if (results.delete(id)) emit(); },
};

/** A language's name in the app language ("Hindi" / "हिन्दी"…). */
export function languageName(code: string): string {
  if (code in LOCALE_INFO) return tr(`features.lang_${code}`);
  try {
    const D = (Intl as unknown as { DisplayNames?: new (l: string[], o: { type: string }) => { of(c: string): string | undefined } }).DisplayNames;
    if (D) return new D([intlTag()], { type: 'language' }).of(code) ?? code;
  } catch { /* no Intl.DisplayNames on this engine */ }
  return code.toUpperCase();
}

let available: string[] | null = null;
const availableLanguages = () => (available ??= (() => { try { return languageNative?.translationLanguages() ?? []; } catch { return []; } })());

export const downloadedModels = async () => (languageNative ? languageNative.downloadedTranslationModels().catch(() => [] as string[]) : []);

/** Identify the text's language and work out what translating it needs. */
export async function prepare(text: string): Promise<TranslationPlan> {
  if (!languageNative) return { kind: 'unknown' };
  const detected = await languageNative.identifyLanguage(text).catch(() => 'und');
  const to = translationTarget(getLocale() as Locale, availableLanguages());
  return planTranslation(detected, to, availableLanguages(), await downloadedModels());
}

export async function downloadModels(langs: string[], wifiOnly: boolean): Promise<boolean> {
  if (!languageNative) return false;
  try {
    for (const l of langs) await languageNative.downloadTranslationModel(l, wifiOnly);
    return true;
  } catch {
    return false;
  }
}

export const deleteModel = async (lang: string) => !!(await languageNative?.deleteTranslationModel(lang).catch(() => false));
export const translatableLanguages = () => availableLanguages();

/** Translate a message whose models are on the phone. */
export async function runTranslation(id: string, text: string, from: string, to: string): Promise<'ok' | 'missing' | 'failed'> {
  if (!languageNative) return 'failed';
  results.set(id, { state: 'running' });
  emit();
  try {
    const out = await languageNative.translate(text, from, to);
    results.set(id, { state: 'done', text: out, from, to, showOriginal: false });
    emit();
    return 'ok';
  } catch (e) {
    results.delete(id);
    emit();
    return errorCode(e) === 'ERR_MODEL_MISSING' ? 'missing' : 'failed';
  }
}
