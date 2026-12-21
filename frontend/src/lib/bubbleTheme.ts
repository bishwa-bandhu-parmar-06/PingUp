import React, { createContext, useContext, useSyncExternalStore } from 'react';
import * as SecureStore from 'expo-secure-store';
import { colors } from '@/theme';
import { useAppTheme } from './appTheme';
import { DEFAULT_BUBBLE, isBubbleTheme, resolveBubbles, type ResolvedBubbles } from './bubbleThemeCore';

export * from './bubbleThemeCore';

/**
 * Settings › Appearance › Default chat theme › Chat bubble: the saved pair (read synchronously, so a
 * chat never flashes the old colours) and the hook every bubble uses.
 */
const KEY = 'pingup.bubbleTheme.v1';
let current: string = (() => {
  try {
    const v = SecureStore.getItem(KEY);
    return isBubbleTheme(v) ? v : DEFAULT_BUBBLE;
  } catch {
    return DEFAULT_BUBBLE;
  }
})();
const subs = new Set<() => void>();

export const bubbleTheme = {
  get: () => current,
  set(id: string) {
    const next = isBubbleTheme(id) ? id : DEFAULT_BUBBLE;
    if (next === current) return;
    current = next;
    try { SecureStore.setItem(KEY, current); } catch { /* this session only */ }
    subs.forEach((f) => f());
  },
  reset() { bubbleTheme.set(DEFAULT_BUBBLE); },
  subscribe(f: () => void) {
    subs.add(f);
    return () => { subs.delete(f); };
  },
};

export function useBubbleThemeId(): string {
  return useSyncExternalStore(bubbleTheme.subscribe, bubbleTheme.get);
}

/** The colours to draw bubbles with now (follows the app theme too). Pass an id to preview another theme. */
export function useBubbles(previewId?: string): ResolvedBubbles {
  const id = useBubbleThemeId();
  const { mode } = useAppTheme();
  return resolveBubbles(previewId ?? id, mode, colors);
}

/**
 * Text colours inside one bubble: AppText (and the ticks) read this, so everything drawn in a sent or
 * received bubble — text, captions, polls, files, quotes — stays readable on its colour.
 */
export interface BubbleInkValue { text: string; secondary: string; accent: string }
export const BubbleInk = createContext<BubbleInkValue | null>(null);
export const useBubbleInk = () => useContext(BubbleInk);
export const BubbleInkProvider = ({ value, children }: { value: BubbleInkValue; children: React.ReactNode }) =>
  React.createElement(BubbleInk.Provider, { value }, children);
