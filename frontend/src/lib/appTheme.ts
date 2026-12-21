import React, { useSyncExternalStore } from 'react';
import { Appearance } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import {
  applyPalette, DEFAULT_APP_THEME, parseAppTheme, resolveMode, resolvePalette,
  type AppThemeSetting, type ThemeMode,
} from '@/theme';

/**
 * Settings › Appearance › App theme: Dark / Light / System default + an accent colour.
 * Read synchronously at start-up (so the very first frame is already in the right theme) and applied
 * by refilling `colors`; every open screen then redraws (see `ThemeRefresh` in the layouts) while the
 * navigation history stays as it is. "System default" follows the phone's dark/light switch live.
 */
const KEY = 'pingup.appTheme.v1';

function readSaved(): AppThemeSetting {
  try {
    return parseAppTheme(SecureStore.getItem(KEY));
  } catch {
    return DEFAULT_APP_THEME;
  }
}

let setting = readSaved();
let mode: ThemeMode = resolveMode(setting.mode, Appearance.getColorScheme());
let version = 0;
applyPalette(resolvePalette(mode, setting.accent));

interface Snapshot { setting: AppThemeSetting; mode: ThemeMode; version: number }
let snap: Snapshot = { setting, mode, version };
const subs = new Set<() => void>();

function refresh() {
  const nextMode = resolveMode(setting.mode, Appearance.getColorScheme());
  const changed = nextMode !== mode || snap.setting !== setting;
  mode = nextMode;
  if (!changed) return;
  applyPalette(resolvePalette(mode, setting.accent));
  version += 1;
  snap = { setting, mode, version };
  subs.forEach((f) => f());
}

Appearance.addChangeListener(() => { if (setting.mode === 'system') refresh(); });

export const appTheme = {
  get: () => snap,
  set(patch: Partial<AppThemeSetting>) {
    const next = parseAppTheme(JSON.stringify({ ...setting, ...patch }));
    if (next.mode === setting.mode && next.accent === setting.accent) return;
    setting = next;
    try { SecureStore.setItem(KEY, JSON.stringify(setting)); } catch { /* keeps working for this session */ }
    refresh();
  },
  reset() { appTheme.set(DEFAULT_APP_THEME); },
  subscribe(f: () => void) {
    subs.add(f);
    return () => { subs.delete(f); };
  },
};

export function useAppTheme(): Snapshot {
  return useSyncExternalStore(appTheme.subscribe, appTheme.get);
}

/**
 * Wraps each screen (navigator `screenLayout`): when the theme changes the screen's content is
 * re-created with the new colours, while the navigator (and its back history) is untouched.
 */
export function ThemeRefresh({ children }: { children: React.ReactNode }) {
  const { version: v } = useAppTheme();
  return React.createElement(React.Fragment, { key: v }, children);
}
