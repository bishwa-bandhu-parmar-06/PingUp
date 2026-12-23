import { useSyncExternalStore } from 'react';
import { getCatalog } from '@/lib/storage/expo';
import { DEFAULT_CHAT_SETTINGS, parseChatSettings, type ChatSettings } from './chatSettingsCore';

export * from './chatSettingsCore';

/** Settings › Chats, saved on this phone (local prefs) and observable, so the chat screen, the message bubbles, the
 *  reaction bar and the gallery saver all follow a change at once. */
const KEY = 'chatSettings.v1';
let current: ChatSettings = DEFAULT_CHAT_SETTINGS;
let loading: Promise<void> | null = null;
/** changes made before the saved copy came back: they win over the saved values */
let early: Partial<ChatSettings> | null = {};
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

function load(): Promise<void> {
  return (loading ??= (async () => {
    try {
      const v = await getCatalog()?.getPref(KEY);
      if (!v) return;
      const saved = JSON.parse(v) as Partial<ChatSettings>;
      current = parseChatSettings(JSON.stringify({ ...saved, ...early }));
      emit();
      if (early && Object.keys(early).length) void getCatalog()?.setPref(KEY, JSON.stringify(current)).catch(() => undefined);
    } catch { /* no storage / corrupt → defaults */ } finally {
      early = null;
    }
  })());
}

export const chatSettings = {
  get: () => { void load(); return current; },
  /** resolves once the saved settings are read */
  ready: () => load(),
  set(patch: Partial<ChatSettings>) {
    if (early) early = { ...early, ...patch };
    current = parseChatSettings(JSON.stringify({ ...current, ...patch }));
    emit();
    void getCatalog()?.setPref(KEY, JSON.stringify(current)).catch(() => undefined);
  },
  subscribe(f: () => void) {
    void load();
    subs.add(f);
    return () => { subs.delete(f); };
  },
};

export function useChatSettings(): ChatSettings {
  return useSyncExternalStore(chatSettings.subscribe, chatSettings.get);
}
// read at startup: the gallery saver and the first chat screen must see the saved choices
void load();
