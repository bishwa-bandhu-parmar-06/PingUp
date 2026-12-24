/* eslint-disable @typescript-eslint/no-require-imports */
import React from 'react';
import { View } from 'react-native';
import { SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Settings as SettingsIcon } from 'lucide-react-native';
import { t } from '@/i18n';
import { PaneParams, useSettingsPane } from '@/lib/settingsPane';
import { colors } from '@/theme';
import { AppText } from './AppText';

type Screen = () => React.ComponentType;
/** the settings screens the pane can show (see PANE_ROUTES); required lazily, like the router does */
const SCREENS: Record<string, Screen> = {
  '/account': () => require('@/app/account').default,
  '/privacy': () => require('@/app/privacy').default,
  '/manage-lists': () => require('@/app/manage-lists').default,
  '/chat-settings': () => require('@/app/chat-settings').default,
  '/appearance': () => require('@/app/appearance').default,
  '/app-language': () => require('@/app/app-language').default,
  '/notifications': () => require('@/app/notifications').default,
  '/storage': () => require('@/app/storage').default,
  '/help': () => require('@/app/help').default,
  '/profile': () => require('@/app/profile').default,
  '/sign-in-methods': () => require('@/app/sign-in-methods').default,
  '/privacy-option': () => require('@/app/privacy-option').default,
  '/disappearing': () => require('@/app/disappearing').default,
  '/app-lock': () => require('@/app/app-lock').default,
  '/blocked': () => require('@/app/blocked').default,
  '/app-theme': () => require('@/app/app-theme').default,
  '/wallpaper': () => require('@/app/wallpaper').default,
  '/chat-backup': () => require('@/app/chat-backup').default,
  '/free-up-storage': () => require('@/app/free-up-storage').default,
  '/network-usage': () => require('@/app/network-usage').default,
  '/legal': () => require('@/app/legal').default,
  '/diagnostics': () => require('@/app/diagnostics').default,
  '/status-privacy': () => require('@/app/status-privacy').default,
  '/privacy-calls': () => require('@/app/privacy-calls').default,
  '/contact-settings': () => require('@/app/contact-settings').default,
  '/notification-tone': () => require('@/app/notification-tone').default,
  '/chat-theme': () => require('@/app/chat-theme').default,
  '/app-icon': () => require('@/app/app-icon').default,
  '/my-reports': () => require('@/app/my-reports').default,
  '/chat-history': () => require('@/app/chat-history').default,
  '/default-reactions': () => require('@/app/default-reactions').default,
  '/notification-badge': () => require('@/app/notification-badge').default,
};
export const PANE_SCREEN_PATHS = Object.keys(SCREENS);

/** Right pane of wide Settings: the top screen of the pane's stack, or a hint while nothing is picked. */
export function SettingsPaneHost() {
  const stack = useSettingsPane();
  const insets = useSafeAreaInsets();
  const top = stack[stack.length - 1];
  const Screen = top ? SCREENS[top.path]?.() : undefined;
  if (!top || !Screen) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 32, backgroundColor: colors.bg }}>
        <View style={{ width: 84, height: 84, borderRadius: 42, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
          <SettingsIcon size={36} color={colors.accentText} />
        </View>
        <AppText variant="title" style={{ textAlign: 'center' }}>{t('features.settingsPaneTitle')}</AppText>
        <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center', maxWidth: 360 }}>{t('features.settingsPaneSub')}</AppText>
      </View>
    );
  }
  return (
    // the bottom bar sits under the pane, like the embedded chat: no second gesture-bar gap
    <SafeAreaInsetsContext.Provider value={{ ...insets, bottom: 0 }}>
      <PaneParams.Provider value={top.params}>
        {/* the route modules are cached by require: the same component each time */}
        {React.createElement(Screen, { key: `${top.path}:${stack.length}` })}
      </PaneParams.Provider>
    </SafeAreaInsetsContext.Provider>
  );
}
