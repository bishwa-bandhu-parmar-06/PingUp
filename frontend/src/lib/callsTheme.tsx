import React from 'react';
import { StatusBar } from 'expo-status-bar';
import { appTheme } from '@/lib/appTheme';
import { resolvePalette, type Palette } from '@/theme';

let cache: { accent: string; palette: Palette } | null = null;

/** Call screens are always dark: the video, gradients and glass controls are unreadable on a light background. */
export function callColors(): Palette {
  const accent = appTheme.get().setting.accent;
  if (cache?.accent !== accent) cache = { accent, palette: resolvePalette('dark', accent) };
  return cache.palette;
}

/** light status-bar icons over a call screen, even in the Light theme */
export function CallStatusBar() {
  return React.createElement(StatusBar, { style: 'light' });
}
