import React, { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';
import { AppText } from './AppText';
import { t } from '@/i18n';

/** Show it only when the connection stays down this long (a quick reconnect shouldn't flicker). */
const DELAY_MS = 2500;

type NetworkModule = typeof import('expo-network');
/** expo-network is native: a build without it just shows "Waiting for network…" as before */
const netLib: NetworkModule | null = (() => {
  if (!requireOptionalNativeModule('ExpoNetwork')) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-network') as NetworkModule;
  } catch {
    return null;
  }
})();
const hasInternet = (s: { isConnected?: boolean; isInternetReachable?: boolean }) => !!s.isConnected && s.isInternetReachable !== false;

/** WhatsApp's "Waiting for network…" under a tab title: a hint, never a block — every screen still opens from this
 *  phone's data while offline. */
export function NetworkStatus() {
  const { state } = useApp();
  const offline = state.live && !state.online;
  const [shown, setShown] = useState(false);
  const [phoneOnline, setPhoneOnline] = useState(false);
  useEffect(() => {
    if (!offline) return;
    const t = setTimeout(() => setShown(true), DELAY_MS);
    return () => { clearTimeout(t); setShown(false); };
  }, [offline]);
  useEffect(() => {
    if (!offline || !netLib) return;
    let alive = true;
    void netLib.getNetworkStateAsync().then((s) => { if (alive) setPhoneOnline(hasInternet(s)); }).catch(() => {});
    const sub = netLib.addNetworkStateListener((s) => setPhoneOnline(hasInternet(s)));
    return () => { alive = false; sub.remove(); };
  }, [offline]);
  if (!offline || !shown) return null;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }} accessibilityLiveRegion="polite">
      <ActivityIndicator size="small" color={colors.textSecondary} style={{ transform: [{ scale: 0.7 }] }} />
      <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>{phoneOnline ? t('chat.connecting') : t('chat.waitingForNetwork')}</AppText>
    </View>
  );
}
