/** Settings › App language: System default or one of the app's languages. On Android 13+ the choice is the phone's
 *  per-app language, so the system Settings picker and this screen stay one setting. */
import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { setLocale } from '@/i18n/core';
import { LOCALE_INFO, languageOf, parsePref, resolveLocale, type LanguagePref, type Locale } from '@/i18n/locales';
import { languageNative } from './language/native';

const KEY = 'pingup.appLanguage.v1';
const perApp = !!languageNative && languageNative.sdk >= 33;

function systemTags(): string[] {
  try {
    const list = languageNative?.getSystemLanguages();
    if (list?.length) return list;
  } catch { /* older build */ }
  try { return [Intl.DateTimeFormat().resolvedOptions().locale]; } catch { return ['en-IN']; }
}

function readPref(): LanguagePref {
  if (perApp) {
    try {
      const tag = languageNative!.getAppLanguage();
      // set from the system Settings app (or by us): that wins
      return tag ? parsePref(languageOf(tag.split(',')[0])) : 'system';
    } catch { /* fall back to the saved copy */ }
  }
  try { return parsePref(SecureStore.getItem(KEY)); } catch { return 'system'; }
}

let pref: LanguagePref = readPref();
setLocale(resolveLocale(pref, systemTags()));
const subs = new Set<() => void>();

function refresh() {
  const next = readPref();
  const changed = next !== pref;
  pref = next;
  setLocale(resolveLocale(pref, systemTags()));
  if (changed) subs.forEach((f) => f());
}

// the app language or the phone's languages may have changed in system Settings meanwhile
AppState.addEventListener('change', (s) => { if (s === 'active') refresh(); });

export const appLanguage = {
  get: () => pref,
  /** the language the app shows now */
  current: (): Locale => resolveLocale(pref, systemTags()),
  set(next: LanguagePref) {
    try { SecureStore.setItem(KEY, next); } catch { /* this session only */ }
    pref = next;
    // Android may recreate the screen for the new per-app language; the strings switch right away either way
    if (perApp) void languageNative!.setAppLanguage(next === 'system' ? '' : LOCALE_INFO[next].tag).catch(() => {});
    setLocale(resolveLocale(pref, systemTags()));
    subs.forEach((f) => f());
  },
  subscribe(f: () => void) {
    subs.add(f);
    return () => { subs.delete(f); };
  },
};

export function useAppLanguage(): LanguagePref {
  return useSyncExternalStore(appLanguage.subscribe, appLanguage.get);
}
