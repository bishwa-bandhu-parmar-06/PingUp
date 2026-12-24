/** Which chat is open in the Chats tab's right pane (wide windows), and the width hook. */
import { useEffect, useSyncExternalStore } from 'react';
import { Dimensions, useWindowDimensions } from 'react-native';
import { isWideLayout } from './splitLayoutCore';
import { languageNative } from './language/native';

export interface SplitSelection { id: string; search: boolean; n: number; reminder?: boolean }

let current: SplitSelection | null = null;
let n = 0;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

export const splitChat = {
  get: () => current,
  /** `search` opens the chat with its search bar (Contact info › Search) */
  select(id: string, search = false, reminder = false) {
    n += 1;
    current = { id, search, n, ...(reminder ? { reminder: true } : {}) };
    emit();
  },
  clear() {
    if (!current) return;
    current = null;
    emit();
  },
  subscribe(f: () => void) {
    subs.add(f);
    return () => { subs.delete(f); };
  },
};

export const useSplitChat = () => useSyncExternalStore(splitChat.subscribe, splitChat.get);

/** True on wide windows (tablet, unfolded foldable, landscape tablet); follows resize, fold and rotation. */
export function useWideLayout(): boolean {
  // the screen's smallest side, not the window's width: a landscape phone (no orientation lock) stays single
  return isWideLayout(useWindowDimensions().width, Dimensions.get('screen'));
}

/** Phones stay portrait; large screens rotate. Re-checked when the window changes (fold / unfold). */
export function useOrientationPolicy() {
  useEffect(() => {
    if (!languageNative) return;
    const apply = () => void languageNative!.applyOrientation().catch(() => {});
    apply();
    const sub = Dimensions.addEventListener('change', apply);
    return () => sub.remove();
  }, []);
}
