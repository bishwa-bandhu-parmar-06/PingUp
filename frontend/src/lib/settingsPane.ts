/** The Settings tab's right pane on wide windows: an in-pane stack of settings screens. */
import { createContext, useContext, useSyncExternalStore } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { paneEntry, popEntry, pushEntry, type PaneEntry, type PaneHref } from './settingsPaneCore';

let stack: PaneEntry[] = [];
/** the Settings tab shows its two panes and is on screen */
let active = false;
const subs = new Set<() => void>();
const set = (next: PaneEntry[]) => { stack = next; for (const f of subs) f(); };

export const settingsPane = {
  get: () => stack,
  subscribe(f: () => void) { subs.add(f); return () => void subs.delete(f); },
  setActive(on: boolean) { active = on; },
  /** a row in the settings list: that section fills the pane (false: it isn't a pane screen) */
  select(href: PaneHref): boolean {
    const e = paneEntry(href);
    if (!e) return false;
    set([e]);
    return true;
  },
  /** a link inside a pane screen (nav.push): opens in the pane when it can */
  tryPush(href: PaneHref): boolean {
    if (!active || !stack.length) return false;
    const e = paneEntry(href);
    if (!e) return false;
    set(pushEntry(stack, e));
    return true;
  },
  /** back (header arrow, Android back, a screen closing itself): the pane's top screen closes */
  back(): boolean {
    if (!active) return false;
    const next = popEntry(stack);
    if (!next) return false;
    set(next);
    return true;
  },
  clear() { if (stack.length) set([]); },
};

export const useSettingsPane = () => useSyncExternalStore(settingsPane.subscribe, settingsPane.get);

/** set for a screen shown in the pane: its params come from the pane, not the route */
export const PaneParams = createContext<Record<string, string> | null>(null);

/** useLocalSearchParams that also works for a screen inside the Settings pane */
export function useScreenParams<T extends Record<string, string | string[] | undefined>>(): T {
  const route = useLocalSearchParams() as T;
  const pane = useContext(PaneParams);
  return (pane ?? route) as T;
}
