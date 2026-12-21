import React, { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';
import { AppText } from './AppText';

/** Show it only when the connection stays down this long (a quick reconnect shouldn't flicker). */
const DELAY_MS = 2500;

/**
 * WhatsApp's "Waiting for network…" under a tab title: a hint, never a block — every screen still
 * opens from this phone's data while offline.
 */
export function NetworkStatus() {
  const { state } = useApp();
  const offline = state.live && !state.online;
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!offline) return;
    const t = setTimeout(() => setShown(true), DELAY_MS);
    return () => { clearTimeout(t); setShown(false); };
  }, [offline]);
  if (!offline || !shown) return null;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }} accessibilityLiveRegion="polite">
      <ActivityIndicator size="small" color={colors.textSecondary} style={{ transform: [{ scale: 0.7 }] }} />
      <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>Waiting for network…</AppText>
    </View>
  );
}
