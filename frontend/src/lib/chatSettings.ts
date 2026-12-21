import { useSyncExternalStore } from 'react';
import { getCatalog } from '@/lib/storage/expo';
import { DEFAULT_CHAT_SETTINGS, parseChatSettings, type ChatSettings } from './chatSettingsCore';

export * from './chatSettingsCore';

/**
 * Settings › Chats, saved on this phone (local prefs) and observable, so the chat screen, the message
 * bubbles, the reaction bar and the gallery saver all follow a change at once.
 */
const KEY = 'chatSettings.v1';
let current: ChatSettings = DEFAULT_CHAT_SETTINGS;
let loaded = false;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

function load() {
  if (loaded) return;
  loaded = true;
  void getCatalog()?.getPref(KEY).then((v) => {
    if (!v) return;
    current = parseChatSettings(v);
    emit();
  }).catch(() => undefined);
}

export const chatSettings = {
  get: () => { load(); return current; },
  set(patch: Partial<ChatSettings>) {
    current = parseChatSettings(JSON.stringify({ ...current, ...patch }));
    emit();
    void getCatalog()?.setPref(KEY, JSON.stringify(current)).catch(() => undefined);
  },
  subscribe(f: () => void) {
    load();
    subs.add(f);
    return () => { subs.delete(f); };
  },
};

export function useChatSettings(): ChatSettings {
  return useSyncExternalStore(chatSettings.subscribe, chatSettings.get);
}
