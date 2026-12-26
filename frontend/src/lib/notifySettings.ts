import { useSyncExternalStore } from 'react';
import * as SecureStore from 'expo-secure-store';
import { API_URL } from '@/services/api';
import { appLanguage } from './appLanguage';
import { chatLock } from './chatLock';
import { nativeNotify } from './nativeNotify';
import { DEFAULT_RING_MS } from './ringRulesCore';
import { DEFAULT_NOTIFY_SETTINGS, nativeConfig, parseNotifySettings, resetNotify, type NotifySettings } from './notifySettingsCore';

export * from './notifySettingsCore';

/** Settings › Notifications, saved on this phone. */
const KEY = 'pingup.notify.v1';
/** how long a call rings before the server calls it missed (the backend's CALL_RING_TIMEOUT_SECONDS default, 30 s);
 *  a push's own deadline (ru) cuts it shorter */
const RING_MS = DEFAULT_RING_MS;

function readSaved(): NotifySettings {
  try {
    return parseNotifySettings(SecureStore.getItem(KEY));
  } catch {
    return DEFAULT_NOTIFY_SETTINGS;
  }
}

let current = readSaved();
const subs = new Set<() => void>();

let lastSynced = '';
/** channels + routes + locked chats → native (only when something changed) */
export function syncNativeNotify() {
  // never tell native "nothing is locked" before this account's locked chats are read: a message
  // arriving meanwhile would show its text unmasked (the load's change event syncs again)
  if (!chatLock.ready()) return;
  const json = JSON.stringify(nativeConfig(current, { locked: [...chatLock.lockedIds()], apiUrl: API_URL, ringMs: RING_MS }));
  if (json === lastSynced) return;
  lastSynced = json;
  nativeNotify.sync(json);
}
/** locked chats last seen (null until this account's list is read) */
let lockedBefore: Set<string> | null = null;
chatLock.subscribe(() => {
  if (chatLock.ready()) {
    const now = new Set(chatLock.lockedIds());
    // a chat locked just now: a notification already showing its name / preview goes away
    if (lockedBefore) for (const id of now) if (!lockedBefore.has(id)) nativeNotify.cancelChat(id);
    lockedBefore = now;
  } else {
    lockedBefore = null;
  }
  syncNativeNotify();
});
// channel names are in the app language: a new language renames them (same ids, the user's choices stay)
appLanguage.subscribe(syncNativeNotify);

function save(next: NotifySettings) {
  current = next;
  try {
    SecureStore.setItem(KEY, JSON.stringify(next));
  } catch {
    // keeps working for this run
  }
  syncNativeNotify();
  subs.forEach((f) => f());
}

export const notifySettings = {
  get: () => current,
  set(patch: Partial<NotifySettings>) {
    save(parseNotifySettings(JSON.stringify({ ...current, ...patch })));
  },
  /** e.g. update('groups', { vibrate: 'long' }) */
  update<K extends 'messages' | 'groups' | 'calls' | 'status'>(key: K, patch: Partial<NotifySettings[K]>) {
    save(parseNotifySettings(JSON.stringify({ ...current, [key]: { ...current[key], ...patch } })));
  },
  /** defaults, and every Android channel re-created fresh (drops changes made in the phone's settings) */
  reset() { save(resetNotify(current)); },
  subscribe(f: () => void) {
    subs.add(f);
    return () => { subs.delete(f); };
  },
};

export function useNotifySettings(): NotifySettings {
  return useSyncExternalStore(notifySettings.subscribe, notifySettings.get);
}
