import { useSyncExternalStore } from 'react';
import * as SecureStore from 'expo-secure-store';
import { API_URL } from '@/services/api';
import { chatLock } from './chatLock';
import { nativeNotify } from './nativeNotify';
import { DEFAULT_NOTIFY_SETTINGS, nativeConfig, parseNotifySettings, type NotifySettings } from './notifySettingsCore';

export * from './notifySettingsCore';

/**
 * Settings › Notifications, saved on this phone. Read synchronously (the call screen and the message
 * handler need it at once) and mirrored to the native side, which builds the notifications — also
 * when PingUp is closed and a push arrives.
 */
const KEY = 'pingup.notify.v1';
/** how long a call rings before the server calls it missed (the backend's CALL_RING_TIMEOUT_SECONDS default) */
const RING_MS = 35_000;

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
  const json = JSON.stringify(nativeConfig(current, { locked: [...chatLock.lockedIds()], apiUrl: API_URL, ringMs: RING_MS }));
  if (json === lastSynced) return;
  lastSynced = json;
  nativeNotify.sync(json);
}
chatLock.subscribe(syncNativeNotify);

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
  reset() { save(DEFAULT_NOTIFY_SETTINGS); },
  subscribe(f: () => void) {
    subs.add(f);
    return () => { subs.delete(f); };
  },
};

export function useNotifySettings(): NotifySettings {
  return useSyncExternalStore(notifySettings.subscribe, notifySettings.get);
}
