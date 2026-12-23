import React, { useCallback } from 'react';
import { StatusBar, View, type ViewStyle } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors } from '@/theme';

/** Full-screen container: dark background + top safe-area padding (Android is edge-to-edge). */
export function Screen({ children, style, noTop, bg = colors.bg }: { children: React.ReactNode; style?: ViewStyle; noTop?: boolean; bg?: string }) {
  const insets = useSafeAreaInsets();
  return <View style={[{ flex: 1, backgroundColor: bg, paddingTop: noTop ? 0 : insets.top }, style]}>{children}</View>;
}

/** Spacer equal to the bottom safe-area inset (gesture bar). */
export function BottomInset({ extra = 0 }: { extra?: number }) {
  const insets = useSafeAreaInsets();
  return <View style={{ height: insets.bottom + extra }} />;
}

/** Status-bar icon colour for one screen, while that screen is focused. */
export function useStatusBarStyle(style: 'light' | 'dark') {
  useFocusEffect(
    useCallback(() => {
      const entry = StatusBar.pushStackEntry({ barStyle: style === 'light' ? 'light-content' : 'dark-content', animated: true });
      return () => StatusBar.popStackEntry(entry);
    }, [style]),
  );
}

/** Component form of `useStatusBarStyle('light')`, for always-dark screens: `<LightStatusBar />`. */
export function LightStatusBar() {
  useStatusBarStyle('light');
  return null;
}
