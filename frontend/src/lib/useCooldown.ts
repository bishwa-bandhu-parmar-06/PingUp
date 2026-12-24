import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { addToIndex, cooldownKey, cooldownLeft, parseEndsAt } from './cooldownCore';

const PREFIX = 'pingup.cooldown.';
const INDEX = `${PREFIX}_index`;
const storeKey = (key: string) => `${PREFIX}${key}`;
const get = (k: string) => { try { return SecureStore.getItem(k); } catch { return null; } };
const read = (key?: string) => (key ? parseEndsAt(get(storeKey(key)), Date.now()) : 0);
const remember = (k: string) => { try { SecureStore.setItem(INDEX, JSON.stringify(addToIndex(get(INDEX), k))); } catch { /* best effort */ } };

/** "Resend code" countdown. It counts to an end time, so it keeps running while the app is in the background,
 *  and with a `screen` it survives the app being closed. Keyed per screen + identifier (email / phone). */
export function useCooldown(screen?: string, identifier?: string | null) {
  const key = screen ? cooldownKey(screen, identifier) : undefined;
  const [shown, setShown] = useState({ key, endsAt: read(key) });
  // a different email / phone: its own countdown
  if (shown.key !== key) setShown({ key, endsAt: read(key) });
  const endsAt = shown.key === key ? shown.endsAt : read(key);
  const [now, setNow] = useState(() => Date.now());
  const left = cooldownLeft(endsAt, now);
  useEffect(() => {
    if (left <= 0) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    // coming back to the app: show the time that really passed at once
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') setNow(Date.now()); });
    return () => { clearInterval(t); sub.remove(); };
  }, [left > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  return {
    left,
    start(seconds: number) {
      const t = Date.now();
      const end = t + Math.max(0, Math.round(seconds)) * 1000;
      setNow(t);
      setShown({ key, endsAt: end });
      if (!key || !screen) return;
      try { SecureStore.setItem(storeKey(key), String(end)); } catch { /* still counts while open */ }
      remember(storeKey(key));
      // the code step can be reopened for this identifier while its countdown runs
      if (identifier) {
        try { SecureStore.setItem(storeKey(`${screen}.last`), identifier.trim()); } catch { /* best effort */ }
        remember(storeKey(`${screen}.last`));
      }
    },
  };
}

/** The identifier a code was last sent to on `screen`, if its countdown is still running. */
export function pendingCodeFor(screen: string): string | null {
  const id = get(storeKey(`${screen}.last`));
  return id && read(cooldownKey(screen, id)) > 0 ? id : null;
}

/** Session end / account switch: every countdown (and remembered identifier) goes. */
export function clearCooldowns() {
  try {
    const raw = get(INDEX);
    for (const k of addToIndex(raw, INDEX)) SecureStore.deleteItemAsync(k).catch(() => {});
  } catch { /* nothing kept */ }
}
