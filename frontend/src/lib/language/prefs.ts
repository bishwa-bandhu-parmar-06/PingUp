/** Settings › Chats: voice message transcripts (this phone only). */
import { useSyncExternalStore } from 'react';
import { getCatalog } from '@/lib/storage/expo';
import { DEFAULT_LANGUAGE_PREFS, parseLanguagePrefs, type LanguagePrefs } from './languageCore';

export type { LanguagePrefs };

const KEY = 'languagePrefs.v1';
let current = DEFAULT_LANGUAGE_PREFS;
let loaded = false;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

function load() {
  if (loaded) return;
  loaded = true;
  void getCatalog()?.getPref(KEY).then((v) => { if (v) { current = parseLanguagePrefs(v); emit(); } }).catch(() => undefined);
}

export const languagePrefs = {
  get: () => { load(); return current; },
  set(patch: Partial<LanguagePrefs>) {
    current = { ...current, ...patch };
    emit();
    void getCatalog()?.setPref(KEY, JSON.stringify(current)).catch(() => undefined);
  },
  subscribe(f: () => void) { load(); subs.add(f); return () => { subs.delete(f); }; },
};

export const useLanguagePrefs = () => useSyncExternalStore(languagePrefs.subscribe, languagePrefs.get);
