import { useSyncExternalStore } from 'react';
import { getCatalog } from '@/lib/storage/expo';

/** This phone's per-chat media choice from Contact info / Group info (never sent to the server): show this chat's
 *  new media in the gallery — 'default' follows Settings. */
export type MediaVis = 'default' | 'on' | 'off';
interface ChatPrefs { media: Record<string, MediaVis> }

const KEY = 'chatPrefs.v1';
let prefs: ChatPrefs = { media: {} };
let loading: Promise<void> | null = null;
/** changed before the saved copy came back: those newer choices win over the saved ones */
let touched = false;
const subs = new Set<() => void>();
const emit = () => { prefs = { ...prefs }; subs.forEach((f) => f()); };

function load(): Promise<void> {
  return (loading ??= (async () => {
    try {
      const v = await getCatalog()?.getPref(KEY);
      if (!v) return;
      const p = JSON.parse(v) as Partial<ChatPrefs>;
      const saved = p.media && typeof p.media === 'object' ? p.media : {};
      prefs = { media: touched ? { ...saved, ...prefs.media } : saved };
      emit();
    } catch { /* corrupt / no storage → defaults */ }
  })());
}
const save = () => { touched = true; emit(); void getCatalog()?.setPref(KEY, JSON.stringify(prefs)).catch(() => undefined); };

export const chatPrefs = {
  setMedia(id: string, v: MediaVis) {
    const media = { ...prefs.media };
    if (v === 'default') delete media[id]; else media[id] = v;
    prefs.media = media;
    save();
  },
  get: () => { void load(); return prefs; },
  /** resolves once the saved choices are read (the gallery saver must not act on the empty defaults) */
  ready: () => load(),
};

export function useChatPrefs(): ChatPrefs {
  void load();
  return useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => prefs);
}
