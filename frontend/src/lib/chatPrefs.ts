import { useSyncExternalStore } from 'react';
import { getCatalog } from '@/lib/storage/expo';

/**
 * This phone's per-chat media choice from Contact info / Group info (never sent to the server):
 * show this chat's new media in the gallery — 'default' follows Settings.
 *
 * Chat lock lives in `lib/chatLock.ts` (SQLite, per account). Older installs also kept `locked` and
 * another per-chat list here (a removed feature that hid message previews): Chat lock moves `locked`
 * into SQLite once, and both old lists are ignored here and dropped on the next save.
 */
export type MediaVis = 'default' | 'on' | 'off';
interface ChatPrefs { media: Record<string, MediaVis> }

const KEY = 'chatPrefs.v1';
let prefs: ChatPrefs = { media: {} };
let loaded = false;
const subs = new Set<() => void>();
const emit = () => { prefs = { ...prefs }; subs.forEach((f) => f()); };

function load() {
  if (loaded) return;
  loaded = true;
  void getCatalog()?.getPref(KEY).then((v) => {
    if (!v) return;
    try {
      const p = JSON.parse(v) as Partial<ChatPrefs>;
      prefs = { media: p.media && typeof p.media === 'object' ? p.media : {} };
      emit();
    } catch { /* corrupt → defaults */ }
  }).catch(() => undefined);
}
const save = () => { emit(); void getCatalog()?.setPref(KEY, JSON.stringify(prefs)).catch(() => undefined); };

export const chatPrefs = {
  setMedia(id: string, v: MediaVis) {
    const media = { ...prefs.media };
    if (v === 'default') delete media[id]; else media[id] = v;
    prefs.media = media;
    save();
  },
  get: () => prefs,
};

export function useChatPrefs(): ChatPrefs {
  load();
  return useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => prefs);
}
